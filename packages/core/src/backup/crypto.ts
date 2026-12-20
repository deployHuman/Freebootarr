/**
 * Passphrase-encrypted backup envelopes.
 *
 * The state key (`provider-secrets.key`) protects secrets at rest on one
 * install; it is deliberately not reused for exported backups. An operator
 * chooses a passphrase, scrypt stretches it with a fresh salt, and AES-256-GCM
 * encrypts the payload. The file carries only KDF/cipher parameters and
 * ciphertext, never the passphrase or an install key.
 *
 * Wrong passphrases and damaged ciphertext are reported as one refusal: GCM
 * cannot distinguish them without leaking information about the key.
 */

import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scrypt,
  type ScryptOptions,
} from "node:crypto";
import { isRecord } from "../json.js";

export const BACKUP_DOCUMENT_FORMAT = "freebootarr.backup";
export const BACKUP_DOCUMENT_VERSION = 1;
export const STATE_ARCHIVE_FORMAT = "freebootarr.state";
export const STATE_ARCHIVE_VERSION = 1;
export const MIN_BACKUP_PASSPHRASE_LENGTH = 12;

export const BACKUP_KDF_DEFAULTS = Object.freeze({
  name: "scrypt" as const,
  N: 32_768,
  r: 8,
  p: 1,
  keyLen: 32,
});

const SALT_BYTES = 16;
const NONCE_BYTES = 12;
export const BACKUP_TAG_BYTES = 16;
const MAX_PASSPHRASE_LENGTH = 4096;
const CONFIG_AAD = Buffer.from(`${BACKUP_DOCUMENT_FORMAT}/v${BACKUP_DOCUMENT_VERSION}`, "utf8");

export interface BackupKdfParameters {
  readonly name: "scrypt";
  readonly salt: string;
  readonly N: number;
  readonly r: number;
  readonly p: number;
  readonly keyLen: number;
}

export interface BackupCipherParameters {
  readonly name: "aes-256-gcm";
  readonly iv: string;
  readonly tag?: string;
}

export interface EncryptedBackupDocument {
  readonly format: typeof BACKUP_DOCUMENT_FORMAT;
  readonly version: typeof BACKUP_DOCUMENT_VERSION;
  readonly exportedAt: string;
  readonly kdf: BackupKdfParameters;
  readonly cipher: BackupCipherParameters & { readonly tag: string };
  readonly ciphertext: string;
}

export interface StateArchiveHeader {
  readonly format: typeof STATE_ARCHIVE_FORMAT;
  readonly version: typeof STATE_ARCHIVE_VERSION;
  readonly exportedAt: string;
  readonly kdf: BackupKdfParameters;
  readonly cipher: { readonly name: "aes-256-gcm"; readonly iv: string };
  readonly compression: "gzip";
}

export class BackupCryptoError extends Error {
  readonly code:
    | "passphrase-required"
    | "passphrase-short"
    | "passphrase-too-long"
    | "invalid-document"
    | "unsupported-version"
    | "wrong-passphrase";

  constructor(code: BackupCryptoError["code"], message: string) {
    super(message);
    this.name = "BackupCryptoError";
    this.code = code;
  }
}

export function checkBackupPassphrase(passphrase: unknown, minimum = MIN_BACKUP_PASSPHRASE_LENGTH): string {
  if (typeof passphrase !== "string" || passphrase.length === 0) {
    throw new BackupCryptoError("passphrase-required", "a backup passphrase is required");
  }
  if (passphrase.length > MAX_PASSPHRASE_LENGTH) {
    throw new BackupCryptoError(
      "passphrase-too-long",
      `the backup passphrase must be at most ${MAX_PASSPHRASE_LENGTH} characters`,
    );
  }
  if (passphrase.length < minimum) {
    throw new BackupCryptoError(
      "passphrase-short",
      `the backup passphrase must be at least ${minimum} characters`,
    );
  }
  return passphrase;
}

function scryptKey(
  passphrase: string,
  salt: Buffer,
  keyLen: number,
  options: ScryptOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(passphrase, salt, keyLen, options, (error, key) => {
      if (error !== null) reject(error);
      else resolve(key);
    });
  });
}

function validateKdf(value: unknown): BackupKdfParameters {
  if (!isRecord(value)) {
    throw new BackupCryptoError("invalid-document", "the backup has no key-derivation parameters");
  }
  if (value.name !== "scrypt") {
    throw new BackupCryptoError("invalid-document", "the backup uses an unsupported key derivation");
  }
  const N = value.N;
  const r = value.r;
  const p = value.p;
  const keyLen = value.keyLen;
  if (
    typeof N !== "number" ||
    !Number.isInteger(N) ||
    N < 1_024 ||
    N > 131_072 ||
    (N & (N - 1)) !== 0
  ) {
    throw new BackupCryptoError("invalid-document", "the backup names invalid scrypt cost parameters");
  }
  if (typeof r !== "number" || !Number.isInteger(r) || r < 1 || r > 16) {
    throw new BackupCryptoError("invalid-document", "the backup names invalid scrypt block parameters");
  }
  if (typeof p !== "number" || !Number.isInteger(p) || p < 1 || p > 8) {
    throw new BackupCryptoError("invalid-document", "the backup names invalid scrypt parallelisation");
  }
  if (keyLen !== 32) {
    throw new BackupCryptoError("invalid-document", "the backup key length is not 32 bytes");
  }
  if (typeof value.salt !== "string") {
    throw new BackupCryptoError("invalid-document", "the backup has no KDF salt");
  }
  const salt = Buffer.from(value.salt, "base64");
  if (salt.length < 8 || salt.length > 64) {
    throw new BackupCryptoError("invalid-document", "the backup KDF salt is malformed");
  }
  return { name: "scrypt", salt: value.salt, N, r, p, keyLen };
}

function newKdf(): BackupKdfParameters {
  return {
    name: "scrypt",
    salt: randomBytes(SALT_BYTES).toString("base64"),
    N: BACKUP_KDF_DEFAULTS.N,
    r: BACKUP_KDF_DEFAULTS.r,
    p: BACKUP_KDF_DEFAULTS.p,
    keyLen: BACKUP_KDF_DEFAULTS.keyLen,
  };
}

async function deriveKey(passphrase: string, kdf: BackupKdfParameters): Promise<Buffer> {
  const salt = Buffer.from(kdf.salt, "base64");
  const maxmem = Math.max(64 * 1024 * 1024, kdf.N * kdf.r * 256);
  return scryptKey(passphrase, salt, kdf.keyLen, {
    N: kdf.N,
    r: kdf.r,
    p: kdf.p,
    maxmem,
  });
}

function decodeBase64Field(value: unknown, field: string): Buffer {
  if (typeof value !== "string") {
    throw new BackupCryptoError("invalid-document", `the backup ${field} is missing`);
  }
  const bytes = Buffer.from(value, "base64");
  if (bytes.length === 0) {
    throw new BackupCryptoError("invalid-document", `the backup ${field} is empty`);
  }
  return bytes;
}

export function isEncryptedBackupDocument(value: unknown): boolean {
  return isRecord(value) && value.format === BACKUP_DOCUMENT_FORMAT;
}

export async function encryptBackupJson(
  payload: unknown,
  passphrase: string,
  exportedAt: Date = new Date(),
): Promise<EncryptedBackupDocument> {
  const secret = checkBackupPassphrase(passphrase);
  const kdf = newKdf();
  const key = await deriveKey(secret, kdf);
  const iv = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: BACKUP_TAG_BYTES });
  cipher.setAAD(CONFIG_AAD);
  const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    format: BACKUP_DOCUMENT_FORMAT,
    version: BACKUP_DOCUMENT_VERSION,
    exportedAt: exportedAt.toISOString(),
    kdf,
    cipher: { name: "aes-256-gcm", iv: iv.toString("base64"), tag: tag.toString("base64") },
    ciphertext: ciphertext.toString("base64"),
  };
}

export async function decryptBackupJson(document: unknown, passphrase: unknown): Promise<unknown> {
  if (!isRecord(document)) {
    throw new BackupCryptoError("invalid-document", "the backup document must be an object");
  }
  if (document.format !== BACKUP_DOCUMENT_FORMAT) {
    throw new BackupCryptoError("invalid-document", "this is not a Freebootarr backup document");
  }
  if (typeof document.version !== "number" || !Number.isInteger(document.version) || document.version < 1) {
    throw new BackupCryptoError("invalid-document", "the backup version is invalid");
  }
  if (document.version > BACKUP_DOCUMENT_VERSION) {
    throw new BackupCryptoError(
      "unsupported-version",
      `the backup was written by a newer build (${document.version}); this build reads ${BACKUP_DOCUMENT_VERSION}`,
    );
  }
  const secret = checkBackupPassphrase(passphrase, 1);
  const kdf = validateKdf(document.kdf);
  if (!isRecord(document.cipher) || document.cipher.name !== "aes-256-gcm") {
    throw new BackupCryptoError("invalid-document", "the backup uses an unsupported cipher");
  }
  const iv = decodeBase64Field(document.cipher.iv, "cipher IV");
  if (iv.length !== NONCE_BYTES) {
    throw new BackupCryptoError("invalid-document", "the backup cipher IV is malformed");
  }
  const tag = decodeBase64Field(document.cipher.tag, "authentication tag");
  if (tag.length !== BACKUP_TAG_BYTES) {
    throw new BackupCryptoError("invalid-document", "the backup authentication tag is malformed");
  }
  const ciphertext = decodeBase64Field(document.ciphertext, "ciphertext");
  const key = await deriveKey(secret, kdf);
  const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: BACKUP_TAG_BYTES });
  decipher.setAAD(CONFIG_AAD);
  decipher.setAuthTag(tag);
  let plaintext: Buffer;
  try {
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new BackupCryptoError(
      "wrong-passphrase",
      "the backup passphrase is wrong or the file is damaged",
    );
  }
  try {
    return JSON.parse(plaintext.toString("utf8")) as unknown;
  } catch {
    throw new BackupCryptoError("invalid-document", "the decrypted backup is not valid JSON");
  }
}

export interface StateEncryptionContext {
  readonly header: StateArchiveHeader;
  /** Exact header bytes followed by a newline; this is what the archive starts with. */
  readonly headerLine: Buffer;
  /** Associated data bound by GCM (the header bytes without the newline). */
  readonly aad: Buffer;
  readonly key: Buffer;
  readonly iv: Buffer;
}

export async function createStateArchiveHeader(
  passphrase: string,
  exportedAt: Date = new Date(),
): Promise<StateEncryptionContext> {
  const secret = checkBackupPassphrase(passphrase);
  const kdf = newKdf();
  const key = await deriveKey(secret, kdf);
  const iv = randomBytes(NONCE_BYTES);
  const header: StateArchiveHeader = {
    format: STATE_ARCHIVE_FORMAT,
    version: STATE_ARCHIVE_VERSION,
    exportedAt: exportedAt.toISOString(),
    kdf,
    cipher: { name: "aes-256-gcm", iv: iv.toString("base64") },
    compression: "gzip",
  };
  const aad = Buffer.from(JSON.stringify(header), "utf8");
  return { header, headerLine: Buffer.concat([aad, Buffer.from("\n", "utf8")]), aad, key, iv };
}

export async function openStateArchiveHeader(
  headerBytes: Buffer,
  passphrase: unknown,
): Promise<{
  readonly header: StateArchiveHeader;
  readonly key: Buffer;
  readonly iv: Buffer;
  readonly aad: Buffer;
}> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(headerBytes.toString("utf8")) as unknown;
  } catch {
    throw new BackupCryptoError("invalid-document", "the backup archive header is not JSON");
  }
  if (!isRecord(parsed) || parsed.format !== STATE_ARCHIVE_FORMAT) {
    throw new BackupCryptoError("invalid-document", "this is not a Freebootarr state archive");
  }
  if (typeof parsed.version !== "number" || !Number.isInteger(parsed.version) || parsed.version < 1) {
    throw new BackupCryptoError("invalid-document", "the state archive version is invalid");
  }
  if (parsed.version > STATE_ARCHIVE_VERSION) {
    throw new BackupCryptoError(
      "unsupported-version",
      `the state archive was written by a newer build (${parsed.version}); this build reads ${STATE_ARCHIVE_VERSION}`,
    );
  }
  if (parsed.compression !== "gzip") {
    throw new BackupCryptoError("invalid-document", "the state archive uses an unsupported compression");
  }
  const secret = checkBackupPassphrase(passphrase, 1);
  const kdf = validateKdf(parsed.kdf);
  if (!isRecord(parsed.cipher) || parsed.cipher.name !== "aes-256-gcm") {
    throw new BackupCryptoError("invalid-document", "the state archive uses an unsupported cipher");
  }
  const iv = decodeBase64Field(parsed.cipher.iv, "cipher IV");
  if (iv.length !== NONCE_BYTES) {
    throw new BackupCryptoError("invalid-document", "the state archive cipher IV is malformed");
  }
  const key = await deriveKey(secret, kdf);
  return {
    header: parsed as unknown as StateArchiveHeader,
    key,
    iv,
    aad: headerBytes,
  };
}
