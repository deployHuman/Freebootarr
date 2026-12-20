/**
 * The encryption surface under `/api/security/encryption`.
 *
 * Mirrors `packages/server/src/security.ts` and
 * `packages/core/src/secrets/maintenance.ts`. No route returns the key itself,
 * by any verb: a fingerprint answers "is this the same key as my backup?"
 * without being usable. Every entry that names a stored value carries its
 * scope and id, never the value.
 */

export interface SecurityEncryptionKeyView {
  source: "file" | "environment" | "memory";
  /** The short public key id; a comparison token, not the key. */
  fingerprint: string;
  keyFile: string | null;
  createdAt: string | null;
  archivedKeys: number;
}

/** A stored value the report names; the row's content is not part of it. */
export interface SecurityEncryptionRecord {
  scope: "provider" | "setting" | "intent";
  id: string;
  reason: string;
}

export interface SecurityEncryptionCoverage {
  sealed: number;
  plaintext: number;
  unreadable: number;
  /** A sealed value written by the pre-key-id format; a rotation upgrades it. */
  legacy: number;
}

/** `GET /api/security/encryption`: the cheap status, no row is decrypted. */
export interface SecurityEncryptionStatusResponse {
  key: SecurityEncryptionKeyView;
  coverage: SecurityEncryptionCoverage;
  trouble: SecurityEncryptionRecord[];
}

/** `POST /api/security/encryption/verify`: the full decrypt pass. */
export interface SecurityEncryptionVerifyResponse {
  fingerprint: string;
  source: "file" | "environment" | "memory";
  keyFile: string | null;
  createdAt: string | null;
  archivedKeys: number;
  coverage: SecurityEncryptionCoverage;
  plaintext: SecurityEncryptionRecord[];
  unreadable: SecurityEncryptionRecord[];
  checkedAt: string;
}

/** `POST /api/security/encryption/seal`: the setting keys that were sealed. */
export interface SecurityEncryptionSealResponse {
  sealed: string[];
}

/** `POST /api/security/encryption/rotate`: counts, not values. */
export interface SecurityEncryptionRotateResponse {
  dryRun: boolean;
  previousFingerprint: string;
  fingerprint: string;
  rewrapped: { provider: number; integration?: number; setting: number; intent?: number };
  retiredKeys: string[];
  unreadable: SecurityEncryptionRecord[];
}

/** `POST /api/security/encryption/adopt`. */
export interface SecurityEncryptionAdoptResponse {
  keyFile: string;
  fingerprint: string;
  /** True when the environment still supplies the key on the next start. */
  variableStillWins: boolean;
}
