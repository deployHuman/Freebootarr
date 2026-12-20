/**
 * Maintenance over every sealed value: report, backfill and rotate.
 *
 * The report and the rotation read the stores through their own persistence
 * modules and write through their own transactions. This module owns the
 * crypto and the ordering; it does not own a table, which is why it can sit
 * beside the keyring without becoming a second database writer.
 *
 * Rotation order is chosen so a crash loses nothing:
 *
 * 1. the previous key is archived and the new canonical key is written (both
 *    are on disk from this moment);
 * 2. settings rows are re-sealed in one transaction;
 * 3. provider rows are re-sealed in one transaction;
 * 4. integration credentials are re-sealed in one transaction;
 * 5. intent links are re-sealed in one transaction;
 * 6. a verify pass decides which archived keys are still needed.
 *
 * Every envelope names its key, so a row is readable between any two steps.
 */

import { tryParseJson } from "../json.js";
import { inSettingsTransaction, selectSettingKeys } from "../persist/settings.js";
import { inProviderTransaction, selectSecretEnvelopes } from "../persist/registry.js";
import {
  inIntegrationTransaction,
  selectIntegrationSecretEnvelopes,
} from "../persist/integrations.js";
import { rewrapIntents, selectIntentEnvelopes } from "../persist/grabs.js";
import { isWriteOnlySetting } from "../settings/public.js";
import { SecretEnvelopeError, isEnvelope, type SecretScope } from "./envelope.js";
import { defaultSecretStore, listSecretTrouble, type SecretStore } from "./store.js";

export interface SecretTroubleEntry {
  readonly scope: SecretScope;
  readonly id: string;
  readonly reason: string;
}

export interface SecretCoverage {
  readonly sealed: number;
  readonly plaintext: number;
  readonly unreadable: number;
  /** A sealed value written by the pre-key-id format; a rotation upgrades it. */
  readonly legacy: number;
}

export interface SecretReport {
  readonly fingerprint: string;
  readonly source: "file" | "environment" | "memory";
  readonly keyFile: string | null;
  readonly createdAt: string | null;
  readonly archivedKeys: number;
  readonly problem: string | null;
  readonly coverage: SecretCoverage;
  readonly plaintext: readonly SecretTroubleEntry[];
  readonly unreadable: readonly SecretTroubleEntry[];
  readonly checkedAt: string;
}

interface StoredSecret {
  readonly scope: SecretScope;
  readonly id: string;
  readonly envelope: string;
}

function storedSecrets(): StoredSecret[] {
  const found: StoredSecret[] = [];
  for (const row of selectIntentEnvelopes()) {
    found.push({ scope: "intent", id: row.id, envelope: row.link });
  }
  for (const row of selectSecretEnvelopes()) {
    found.push({ scope: "provider", id: row.id, envelope: row.secret_envelope });
  }
  for (const row of selectIntegrationSecretEnvelopes()) {
    found.push({ scope: "integration", id: row.id, envelope: row.secret_envelope });
  }
  for (const row of selectSettingKeys()) {
    if (!isWriteOnlySetting(row.key)) continue;
    // One corrupt setting row is skipped rather than breaking the whole summary.
    const parsed = tryParseJson(row.value_json);
    if (!parsed.ok) continue;
    if (typeof parsed.value !== "string" || parsed.value.length === 0) continue;
    found.push({ scope: "setting", id: row.key, envelope: parsed.value });
  }
  return found;
}

function plaintextSettings(): { id: string; value: string }[] {
  const found: { id: string; value: string }[] = [];
  for (const row of selectSettingKeys()) {
    if (!isWriteOnlySetting(row.key)) continue;
    const parsed = tryParseJson(row.value_json);
    if (!parsed.ok) continue;
    if (typeof parsed.value !== "string" || parsed.value.trim().length === 0) continue;
    if (!isEnvelope(parsed.value)) found.push({ id: row.key, value: parsed.value });
  }
  return found;
}

/**
 * A cheap summary for diagnostics: counts from the stored shape plus the
 * in-memory decrypt failures recorded since start. No row is decrypted, so a
 * diagnostics call cannot be made slow by a large secret set.
 */
export function secretSummary(store: SecretStore = defaultSecretStore()): {
  fingerprint: string;
  source: "file" | "environment" | "memory";
  keyFile: string | null;
  createdAt: string | null;
  archivedKeys: number;
  problem: string | null;
  sealed: number;
  plaintext: number;
  legacy: number;
  unreadable: number;
  trouble: readonly { scope: string; id: string; reason: string }[];
} {
  const status = store.status();
  const secrets = storedSecrets();
  return {
    fingerprint: status.fingerprint,
    source: status.source,
    keyFile: status.keyFile,
    createdAt: status.createdAt,
    archivedKeys: status.archivedKeys,
    problem: status.problem,
    sealed: secrets.length,
    plaintext: plaintextSettings().length,
    legacy: secrets.filter((entry) => !entry.envelope.startsWith("freebootarr:")).length,
    unreadable: listSecretTrouble().length,
    trouble: listSecretTrouble().map((entry) => ({
      scope: entry.scope,
      id: entry.id,
      reason: entry.reason,
    })),
  };
}

/** Decrypts every sealed value; the counts and failures are the point. */
export function inspectSecrets(store: SecretStore = defaultSecretStore()): SecretReport {
  const status = store.status();
  const secrets = storedSecrets();
  const unreadable: SecretTroubleEntry[] = [];
  let legacy = 0;

  for (const entry of secrets) {
    if (!entry.envelope.startsWith("freebootarr:")) legacy += 1;
    try {
      store.open(entry.scope, entry.id, entry.envelope);
    } catch (error) {
      unreadable.push({
        scope: entry.scope,
        id: entry.id,
        reason: error instanceof SecretEnvelopeError ? error.message : "could not be decrypted",
      });
    }
  }

  const plaintext = plaintextSettings().map((entry) => ({
    scope: "setting" as const,
    id: entry.id,
    reason: "stored before encryption at rest; seal it to protect it",
  }));

  return {
    fingerprint: status.fingerprint,
    source: status.source,
    keyFile: status.keyFile,
    createdAt: status.createdAt,
    archivedKeys: status.archivedKeys,
    problem: status.problem,
    coverage: {
      sealed: secrets.length,
      plaintext: plaintext.length,
      unreadable: unreadable.length,
      legacy,
    },
    plaintext,
    unreadable,
    checkedAt: new Date().toISOString(),
  };
}

/**
 * Encrypts write-only settings rows that predate this feature. Idempotent, and
 * it emits no `settings.changed` event: no value changed, only its storage.
 */
export function sealPendingSettings(
  store: SecretStore = defaultSecretStore(),
): { sealed: string[] } {
  const pending = plaintextSettings();
  if (pending.length === 0) return { sealed: [] };
  const sealed: string[] = [];
  inSettingsTransaction((writer) => {
    for (const entry of pending) {
      if (writer.read(entry.id) === undefined) continue;
      writer.rewriteValueJson(entry.id, JSON.stringify(store.seal("setting", entry.id, entry.value)));
      sealed.push(entry.id);
    }
  });

  return { sealed };
}

export interface RotateReport {
  readonly dryRun: boolean;
  readonly previousFingerprint: string;
  readonly fingerprint: string;
  /** Rows that would be (or were) re-sealed. */
  readonly rewrapped: {
    readonly provider: number;
    readonly integration?: number;
    readonly setting: number;
    readonly intent?: number;
  };
  readonly retiredKeys: readonly string[];
  readonly unreadable: readonly SecretTroubleEntry[];
}

/**
 * Replaces the key, re-seals every envelope, and retires keys nothing uses.
 * `dryRun` reports the work without touching the key or a row.
 */
export function rotateSecrets(
  options: { readonly dryRun?: boolean } = {},
  store: SecretStore = defaultSecretStore(),
): RotateReport {
  const before = store.status();
  const secrets = storedSecrets();
  const intentCount = secrets.filter((entry) => entry.scope === "intent").length;
  const integrationCount = secrets.filter((entry) => entry.scope === "integration").length;
  const counts = {
    ...(intentCount > 0 ? { intent: intentCount } : {}),
    ...(integrationCount > 0 ? { integration: integrationCount } : {}),
    provider: secrets.filter((entry) => entry.scope === "provider").length,
    setting: secrets.filter((entry) => entry.scope === "setting").length,
  };

  if (options.dryRun === true) {
    return {
      dryRun: true,
      previousFingerprint: before.fingerprint,
      fingerprint: before.fingerprint,
      rewrapped: counts,
      retiredKeys: [],
      unreadable: [],
    };
  }

  // An environment-supplied key cannot be replaced from inside the process;
  // rotating would write a file the next start would ignore.
  const { currentKeyId, previousKeyId } = store.keyring.rotate();
  const at = new Date().toISOString();
  const unreadable: SecretTroubleEntry[] = [];
  const rewrapped = {
    provider: 0,
    setting: 0,
    ...(intentCount > 0 ? { intent: 0 } : {}),
    ...(integrationCount > 0 ? { integration: 0 } : {}),
  };

  inSettingsTransaction((writer) => {
    for (const entry of secrets) {
      if (entry.scope !== "setting") continue;
      try {
        writer.rewriteValueJson(
          entry.id,
          JSON.stringify(store.reencrypt(entry.scope, entry.id, entry.envelope)),
        );
        rewrapped.setting += 1;
      } catch (error) {
        unreadable.push({
          scope: entry.scope,
          id: entry.id,
          reason: error instanceof SecretEnvelopeError ? error.message : "could not be re-sealed",
        });
      }
    }
  });

  inProviderTransaction((writer) => {
    for (const entry of secrets) {
      if (entry.scope !== "provider") continue;
      try {
        writer.rewriteSecret(
          entry.id,
          store.reencrypt(entry.scope, entry.id, entry.envelope),
          at,
        );
        rewrapped.provider += 1;
      } catch (error) {
        unreadable.push({
          scope: entry.scope,
          id: entry.id,
          reason: error instanceof SecretEnvelopeError ? error.message : "could not be re-sealed",
        });
      }
    }
  });

  if (integrationCount > 0) {
    inIntegrationTransaction((writer) => {
      for (const entry of secrets) {
        if (entry.scope !== "integration") continue;
        try {
          writer.rewriteSecret(
            entry.id,
            store.reencrypt(entry.scope, entry.id, entry.envelope),
            at,
          );
          rewrapped.integration = (rewrapped.integration ?? 0) + 1;
        } catch (error) {
          unreadable.push({
            scope: entry.scope,
            id: entry.id,
            reason: error instanceof SecretEnvelopeError ? error.message : "could not be re-sealed",
          });
        }
      }
    });
  }

  if (intentCount > 0) {
    rewrapIntents((id, link) => {
      try {
        const sealed = store.reencrypt("intent", id, link);
        rewrapped.intent = (rewrapped.intent ?? 0) + 1;
        return sealed;
      } catch (error) {
        if (!(error instanceof SecretEnvelopeError)) throw error;
        unreadable.push({ scope: "intent", id, reason: error.message });
        return link;
      }
    });
  }

  // Keep the previous key while any envelope still names an older epoch. A
  // failed re-seal above is exactly the case that keeps it.
  const stillReferenced = new Set<string>([currentKeyId]);
  for (const entry of storedSecrets()) {
    const match = /^freebootarr:v2:([0-9a-f]{16}):/.exec(entry.envelope);
    if (match?.[1] !== undefined) stillReferenced.add(match[1]);
  }
  const retiredKeys =
    unreadable.length === 0 && !stillReferenced.has(previousKeyId)
      ? store.keyring.retireArchived(stillReferenced)
      : [];

  return {
    dryRun: false,
    previousFingerprint: before.fingerprint,
    fingerprint: store.status().fingerprint,
    rewrapped,
    retiredKeys,
    unreadable,
  };
}
