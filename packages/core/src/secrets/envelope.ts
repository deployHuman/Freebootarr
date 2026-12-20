/**
 * The envelope: one sealed value, and the only code in the tree that calls
 * `node:crypto`.
 *
 * ## Why a key id is in the envelope
 *
 * A rotation has to be safe to interrupt. Every ciphertext names the key that
 * sealed it, so a row is readable the moment it is written and stays readable
 * while the rest of the database is re-encrypted under a new key. "Current key"
 * only decides what *new* writes use; it never decides what an old row needs.
 *
 * ## The associated data is what stops a ciphertext moving
 *
 * AAD binds the bytes to a scope and an id: a secret copied from one provider
 * row to another, or from a provider row into a settings leaf, fails to
 * authenticate instead of silently becoming that value. The namespace table is
 * here and nowhere else:
 *
 *   freebootarr/provider/<provider id>/v2
 *   freebootarr/integration/<integration id>/v2
 *   freebootarr/setting/<leaf key>/v2
 *   freebootarr/intent/<intent id>/v2
 *
 * Legacy v1 envelopes carried no key id and used the provider namespace only;
 * they stay readable forever and are upgraded by a rotation.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export const ENVELOPE_MAGIC = "freebootarr";
export const ENVELOPE_VERSION = "v2";
const LEGACY_VERSION = "v1";

const NONCE_BYTES = 12;
const TAG_BYTES = 16;
export const SECRET_KEY_BYTES = 32;
const KEY_ID_CHARS = 16;

export const SECRET_SCOPES = ["provider", "integration", "setting", "intent"] as const;
export type SecretScope = (typeof SECRET_SCOPES)[number];

export function isSecretScope(value: unknown): value is SecretScope {
  return typeof value === "string" && (SECRET_SCOPES as readonly string[]).includes(value);
}

export interface SecretEnvelope {
  readonly version: typeof ENVELOPE_VERSION | typeof LEGACY_VERSION;
  /** Null for a legacy v1 envelope, which named no key. */
  readonly keyId: string | null;
  readonly nonce: Buffer;
  readonly tag: Buffer;
  readonly ciphertext: Buffer;
}

/** A failure the caller may report by id; it never carries plaintext. */
export class SecretEnvelopeError extends Error {
  readonly code: "secret-format" | "secret-unreadable" | "secret-key-missing" | "secret-key-invalid";

  constructor(message: string, code: SecretEnvelopeError["code"] = "secret-format") {
    super(message);
    this.name = "SecretEnvelopeError";
    this.code = code;
  }
}

/** The key id is a fingerprint: short enough to show, long enough not to collide. */
export function keyIdOf(key: Uint8Array): string {
  return createHash("sha256").update(key).digest("hex").slice(0, KEY_ID_CHARS);
}

/** Accepts base64, `base64:`, `hex:` or 64 hex characters, like the v1 file. */
export function decodeKeyMaterial(text: string): Buffer {
  const trimmed = text.trim();
  let bytes: Buffer;
  if (trimmed.startsWith("base64:")) bytes = Buffer.from(trimmed.slice("base64:".length), "base64");
  else if (trimmed.startsWith("hex:")) bytes = Buffer.from(trimmed.slice("hex:".length), "hex");
  else if (/^[0-9a-f]{64}$/i.test(trimmed)) bytes = Buffer.from(trimmed, "hex");
  else bytes = Buffer.from(trimmed, "base64");

  if (bytes.length !== SECRET_KEY_BYTES) {
    throw new Error(
      `a secret key must be ${SECRET_KEY_BYTES} bytes (base64 or 64 hex characters)`,
    );
  }
  return bytes;
}

export function isEnvelope(value: unknown): boolean {
  if (typeof value !== "string") return false;
  if (value.startsWith(`${ENVELOPE_MAGIC}:${ENVELOPE_VERSION}:`)) return true;
  // A legacy envelope is four base64 fields; the shape check keeps a legacy
  // plaintext value that happens to start with "v1:" from being read as
  // ciphertext. Nothing else in the tree may use this test.
  return /^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/.test(value);
}

export function parseEnvelope(envelope: string): SecretEnvelope {
  if (!isEnvelope(envelope)) {
    throw new SecretEnvelopeError(`the stored secret is not in a format this build understands`);
  }
  if (envelope.startsWith(`${ENVELOPE_MAGIC}:`)) {
    const parts = envelope.split(":");
    if (parts.length !== 6 || parts[0] !== ENVELOPE_MAGIC || parts[1] !== ENVELOPE_VERSION) {
      throw new SecretEnvelopeError(`the stored secret is not in a format this build understands`);
    }
    const [, , keyId, nonce, tag, ciphertext] = parts;
    return requireFields(ENVELOPE_VERSION, keyId ?? "", nonce ?? "", tag ?? "", ciphertext ?? "");
  }
  const [, nonce, tag, ciphertext] = envelope.split(":");
  return requireFields(LEGACY_VERSION, null, nonce ?? "", tag ?? "", ciphertext ?? "");
}

function requireFields(
  version: SecretEnvelope["version"],
  keyId: string | null,
  nonceText: string,
  tagText: string,
  ciphertextText: string,
): SecretEnvelope {
  const nonce = Buffer.from(nonceText, "base64");
  const tag = Buffer.from(tagText, "base64");
  const ciphertext = Buffer.from(ciphertextText, "base64");
  if (nonce.length !== NONCE_BYTES || tag.length !== TAG_BYTES) {
    throw new SecretEnvelopeError(`the stored secret is truncated; re-enter it`);
  }
  if (version === ENVELOPE_VERSION && !/^[0-9a-f]{16}$/.test(keyId ?? "")) {
    throw new SecretEnvelopeError(`the stored secret names an invalid key`);
  }
  return { version, keyId, nonce, tag, ciphertext };
}

/** The one namespace table. v1 keeps the provider-only AAD it was written with. */
export function associatedData(
  scope: SecretScope,
  id: string,
  version: SecretEnvelope["version"],
): Buffer {
  if (version === LEGACY_VERSION) {
    return Buffer.from(`freebootarr/provider/${id}/${LEGACY_VERSION}`, "utf8");
  }
  return Buffer.from(`freebootarr/${scope}/${id}/${version}`, "utf8");
}

export function sealWithKey(key: Buffer, scope: SecretScope, id: string, plaintext: string): string {
  const keyId = keyIdOf(key);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(associatedData(scope, id, ENVELOPE_VERSION));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    ENVELOPE_MAGIC,
    ENVELOPE_VERSION,
    keyId,
    nonce.toString("base64"),
    tag.toString("base64"),
    ciphertext.toString("base64"),
  ].join(":");
}

export function openWithKey(
  key: Buffer,
  scope: SecretScope,
  id: string,
  envelope: SecretEnvelope,
): string {
  const decipher = createDecipheriv("aes-256-gcm", key, envelope.nonce, {
    authTagLength: TAG_BYTES,
  });
  decipher.setAAD(associatedData(scope, id, envelope.version));
  decipher.setAuthTag(envelope.tag);
  try {
    return Buffer.concat([decipher.update(envelope.ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new SecretEnvelopeError(
      `the stored secret could not be decrypted; the key changed, the value was copied from ` +
        `another row, or the row is damaged. Re-enter the secret.`,
      "secret-unreadable",
    );
  }
}
