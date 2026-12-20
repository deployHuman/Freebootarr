import { isRecord } from "../../json.js";
import type { ProviderRow } from "../../persist/registry.js";
import type { SecretStore } from "../../secrets/index.js";
import { implementationFor } from "../implementations.js";
import {
  maskSecret,
  ProviderRegistryError,
  ProviderSecretError,
  SECRET_MASK,
  type ProviderKind,
  type ProviderView,
} from "../types.js";

export function hintFor(values: Record<string, string> | null): Record<string, string> | null {
  if (values === null) return null;
  const entries = Object.entries(values).filter(([, value]) => value.length > 0);
  if (entries.length === 0) return null;
  return Object.fromEntries(entries.map(([field, value]) => [field, maskSecret(value)]));
}

export interface SealedSecretFields {
  readonly secretEnvelope: string | null;
  readonly secretHintJson: string | null;
}

/** Encrypt the secret payload and persist only its masked hint beside it. */
export function sealSecrets(
  box: SecretStore,
  id: string,
  values: Record<string, string> | null,
): SealedSecretFields {
  const hint = hintFor(values);
  return {
    secretEnvelope: hint === null ? null : box.seal("provider", id, JSON.stringify(values)),
    secretHintJson: hint === null ? null : JSON.stringify(hint),
  };
}

export function parseObject(json: string, what: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new ProviderRegistryError("storage", `a stored provider row has unreadable ${what}`);
  }
  if (!isRecord(parsed)) {
    throw new ProviderRegistryError("storage", `a stored provider row has a ${what} that is not an object`);
  }
  return parsed;
}

/** Key-order-insensitive comparison, so an unchanged settings object is not "changed". */
export function stableJson(value: unknown): string {
  if (!isRecord(value)) return JSON.stringify(value);
  return JSON.stringify(
    Object.fromEntries(Object.entries(value).sort(([left], [right]) => (left < right ? -1 : 1))),
  );
}

export function decryptRow(box: SecretStore, row: ProviderRow): Record<string, string> {
  if (row.secret_envelope === null) return {};
  try {
    const parsed = JSON.parse(box.open("provider", row.id, row.secret_envelope)) as unknown;
    if (!isRecord(parsed)) throw new Error("the secret payload is not an object");
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string" && value.length > 0) out[key] = value;
    }
    return out;
  } catch (error) {
    if (ProviderRegistryError.is(error)) throw error;
    throw new ProviderSecretError(
      row.id,
      `the stored secret for ${row.id} is unreadable; re-enter it`,
    );
  }
}

export function viewOfRow(row: ProviderRow): ProviderView {
  const kind = row.kind as ProviderKind;
  const descriptor = implementationFor(kind, row.implementation);
  const hint = row.secret_hint_json === null
    ? {}
    : parseObject(row.secret_hint_json, "secret_hint_json");

  // The hint is written by `hintFor`, but a hand-edited row or a future
  // format must not be able to turn a read into a disclosure: a value that
  // is not already a mask becomes the bare mask.
  const secrets: Record<string, string> = {};
  for (const [field, value] of Object.entries(hint)) {
    if (typeof value === "string" && value.length > 0) {
      secrets[field] = value.startsWith(SECRET_MASK) ? value : SECRET_MASK;
    }
  }

  return {
    id: row.id,
    kind,
    implementation: row.implementation,
    name: row.name,
    enabled: row.enabled === 1,
    archived: row.archived_at !== null,
    settings: parseObject(row.settings_json, "settings_json"),
    available: descriptor?.available ?? false,
    unavailableReason: descriptor === null ? "unknown-implementation" : descriptor.unavailableReason,
    secrets,
    hasSecrets: row.secret_envelope !== null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at,
  };
}
