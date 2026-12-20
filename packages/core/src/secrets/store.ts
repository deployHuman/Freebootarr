/**
 * The seam every credential store uses: seal, open, re-encrypt.
 *
 * A caller persists the returned string verbatim in its own column, in its own
 * transaction — this module never touches SQLite and never decides *which*
 * fields are secret. That policy stays with the settings surface (`writeOnly`)
 * and each implementation's declared secret fields, so there is one home for
 * the crypto and one home per policy.
 *
 * A failure is recorded by scope and id, never by value, and is also thrown so
 * the calling store can shape its own error type. The record exists so the
 * Encryption page and diagnostics can say "one stored secret cannot be
 * decrypted" without every page load having to decrypt everything.
 */

import {
  isEnvelope,
  openWithKey,
  parseEnvelope,
  sealWithKey,
  SecretEnvelopeError,
  type SecretScope,
} from "./envelope.js";
import { SecretKeyring, type SecretKeyStatus, type SecretKeyringOptions } from "./keyring.js";
import { messageOf } from "../errors.js";

export interface SecretTrouble {
  readonly scope: SecretScope;
  readonly id: string;
  readonly code: SecretEnvelopeError["code"];
  readonly reason: string;
  readonly at: string;
}

const MAX_TROUBLE = 200;
const trouble = new Map<string, SecretTrouble>();

function troubleKey(scope: SecretScope, id: string): string {
  return `${scope}:${id}`;
}

export function noteSecretTrouble(
  scope: SecretScope,
  id: string,
  error: SecretEnvelopeError,
  at: string = new Date().toISOString(),
): void {
  if (trouble.size >= MAX_TROUBLE && !trouble.has(troubleKey(scope, id))) {
    const oldest = trouble.keys().next().value;
    if (oldest !== undefined) trouble.delete(oldest);
  }
  trouble.set(troubleKey(scope, id), {
    scope,
    id,
    code: error.code,
    reason: error.message,
    at,
  });
}

export function clearSecretTrouble(scope: SecretScope, id: string): void {
  trouble.delete(troubleKey(scope, id));
}

export function listSecretTrouble(): readonly SecretTrouble[] {
  return [...trouble.values()];
}

/** Test seam: the record is process memory, not a store. */
export function resetSecretTrouble(): void {
  trouble.clear();
}

export interface SecretStoreOptions extends SecretKeyringOptions {
  /** Injected so a settings or registry test needs no ambient environment. */
  readonly keyring?: SecretKeyring;
  readonly clock?: () => string;
}

export class SecretStore {
  readonly keyring: SecretKeyring;
  readonly #clock: () => string;

  constructor(options: SecretStoreOptions = {}) {
    this.keyring = options.keyring ?? new SecretKeyring(options);
    this.#clock = options.clock ?? (() => new Date().toISOString());
  }

  seal(scope: SecretScope, id: string, plaintext: string): string {
    const current = this.keyring.current();
    return sealWithKey(current.key, scope, id, plaintext);
  }

  open(scope: SecretScope, id: string, envelope: string): string {
    try {
      const parsed = parseEnvelope(envelope);
      if (parsed.version === "v2" && parsed.keyId !== null) {
        const candidate = this.keyring.candidates().get(parsed.keyId);
        if (candidate === undefined) {
          throw new SecretEnvelopeError(
            `the stored secret was sealed with key ${parsed.keyId}, which is not present; ` +
              `restore that key file or re-enter the secret`,
            "secret-key-missing",
          );
        }
        const plaintext = openWithKey(candidate.key, scope, id, parsed);
        clearSecretTrouble(scope, id);
        return plaintext;
      }

      // Legacy v1 named no key, so every candidate is tried with the provider
      // namespace it was written under. One success clears the record.
      for (const candidate of this.keyring.candidates().values()) {
        try {
          const plaintext = openWithKey(candidate.key, scope, id, parsed);
          clearSecretTrouble(scope, id);
          return plaintext;
        } catch {
          // Try the next archived key; a legacy row is rare and small.
        }
      }
      throw new SecretEnvelopeError(
        `the stored secret could not be decrypted; the key changed or the row was copied. ` +
          `Re-enter the secret.`,
        "secret-unreadable",
      );
    } catch (error) {
      const failure =
        error instanceof SecretEnvelopeError
          ? error
          : new SecretEnvelopeError(
              messageOf(error),
              "secret-unreadable",
            );
      noteSecretTrouble(scope, id, failure, this.#clock());
      throw failure;
    }
  }

  /** Decrypt with whichever key sealed the value and seal it with the current one. */
  reencrypt(scope: SecretScope, id: string, envelope: string): string {
    return this.seal(scope, id, this.open(scope, id, envelope));
  }

  /** Whether a stored value is already a sealed envelope this build wrote. */
  isSealed(value: unknown): boolean {
    return isEnvelope(value);
  }

  status(): SecretKeyStatus {
    return this.keyring.status();
  }
}

let shared: SecretStore | null = null;

/** The process-wide store; constructed lazily so no import creates a key. */
export function defaultSecretStore(): SecretStore {
  shared ??= new SecretStore();
  return shared;
}

/** Test seam: a different state directory or environment needs a new store. */
export function resetDefaultSecretStore(): void {
  shared = null;
}
