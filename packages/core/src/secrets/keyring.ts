/**
 * The keyring: the only code that reads, creates or replaces a secret key.
 *
 * ## Where the key comes from
 *
 * The environment (`FREEBOOTARR_PROVIDER_KEY`, or the legacy
 * `OVERTURE_PROVIDER_KEY`) wins when it is set, because a deployment with a
 * secret store expects that store to be the source. Otherwise the canonical
 * file under the state directory is read, and created `0600` on the first
 * sealed write. There is deliberately no key material in the image and none in
 * the database: the file lives beside `app.db`, in the volume.
 *
 * ## Epochs without a key table
 *
 * A key id is the SHA-256 of the key itself, so the keyring needs no registry
 * of keys: the envelope names the id and the keyring looks for a file with that
 * name. The canonical file is the current key; every earlier key that may still
 * decrypt a row sits in `<state>/keys/<keyId>.key`, `0600`. Rotation writes the
 * new canonical file with a temp file and a rename, archives the old one first,
 * and leaves both readable until a verify pass says nothing needs the old one.
 * A crash in the middle therefore loses nothing.
 *
 * ## What this is not
 *
 * Not a KMS, not a hardware boundary, and not end-to-end encryption. It defends
 * a copied database, dump or backup. It does not defend root, the process
 * memory, or anyone who can read the whole state directory.
 */

import fs from "node:fs";
import path from "node:path";

import { CONFIG } from "../config/index.js";
import { stateDir } from "../db.js";
import {
  decodeKeyMaterial,
  keyIdOf,
  SecretEnvelopeError,
  SECRET_KEY_BYTES,
} from "./envelope.js";
import { randomBytes } from "node:crypto";

const ENV_NAMES = ["FREEBOOTARR_PROVIDER_KEY", "OVERTURE_PROVIDER_KEY"] as const;
const ARCHIVE_DIR = "keys";

export type SecretKeySource = "file" | "environment" | "memory";

export interface SecretKeyStatus {
  readonly source: SecretKeySource;
  /** The short public fingerprint; never the key. */
  readonly fingerprint: string;
  /** The canonical file, or null when the key came from the environment. */
  readonly keyFile: string | null;
  /** When the canonical file was last written, or null. */
  readonly createdAt: string | null;
  /** How many earlier keys are still on disk for old envelopes. */
  readonly archivedKeys: number;
  /** Why the key cannot be used, when it cannot; null on a healthy key. */
  readonly problem: string | null;
}

export interface SecretKeyringOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly stateDir?: string;
  /** Full path to the canonical key file; defaults to `<state>/<CONFIG key file>`. */
  readonly keyFile?: string;
  /** Raw key bytes; tests only. Takes precedence over everything else. */
  readonly key?: Uint8Array;
}

interface Candidate {
  readonly key: Buffer;
  readonly source: SecretKeySource;
  readonly keyFile: string | null;
}

export class SecretKeyring {
  readonly #env: Readonly<Record<string, string | undefined>>;
  readonly #canonical: string;
  readonly #archiveDir: string;
  readonly #memoryKey: Buffer | null;

  constructor(options: SecretKeyringOptions = {}) {
    this.#env = options.env ?? process.env;
    const state = options.stateDir ?? stateDir();
    this.#canonical =
      options.keyFile ?? path.join(state, CONFIG.registry.secretKeyFile.default);
    this.#archiveDir = path.join(state, ARCHIVE_DIR);
    this.#memoryKey =
      options.key === undefined ? null : Buffer.from(options.key);
    if (this.#memoryKey !== null && this.#memoryKey.length !== SECRET_KEY_BYTES) {
      throw new TypeError(`a secret key must be exactly ${SECRET_KEY_BYTES} bytes`);
    }
  }

  get keyFile(): string {
    return this.#canonical;
  }

  /** The key new envelopes use. Creates the canonical file when there is none. */
  current(): Candidate {
    if (this.#memoryKey !== null) {
      return { key: this.#memoryKey, source: "memory", keyFile: null };
    }
    const fromEnv = this.#envKey();
    if (fromEnv !== null) return fromEnv;

    const existing = this.#readKeyFile(this.#canonical, "secret-key-invalid");
    if (existing !== null) return { key: existing, source: "file", keyFile: this.#canonical };
    return { key: this.#createCanonical(), source: "file", keyFile: this.#canonical };
  }

  /** The current key if it exists; never creates one. */
  currentIfPresent(): Candidate | null {
    if (this.#memoryKey !== null) {
      return { key: this.#memoryKey, source: "memory", keyFile: null };
    }
    const fromEnv = this.#envKey();
    if (fromEnv !== null) return fromEnv;
    const existing = this.#readKeyFile(this.#canonical, "secret-key-invalid");
    return existing === null ? null : { key: existing, source: "file", keyFile: this.#canonical };
  }

  /** Every key that may open an existing envelope, by id. */
  candidates(): Map<string, Candidate> {
    const found = new Map<string, Candidate>();
    for (const candidate of [this.currentIfPresent(), ...this.#archived()]) {
      if (candidate === null) continue;
      found.set(keyIdOf(candidate.key), candidate);
    }
    return found;
  }

  status(): SecretKeyStatus {
    let current: Candidate | null;
    try {
      current = this.currentIfPresent();
    } catch (error) {
      // A status read must be able to describe a broken configuration instead
      // of failing the page that exists to diagnose it.
      return {
        source: "environment",
        fingerprint: "",
        keyFile: null,
        createdAt: null,
        archivedKeys: this.#archived().length,
        problem: error instanceof Error ? error.message : String(error),
      };
    }
    const keyFile = current?.keyFile ?? null;
    let createdAt: string | null = null;
    if (keyFile !== null) {
      try {
        createdAt = fs.statSync(keyFile).mtime.toISOString();
      } catch {
        createdAt = null;
      }
    }
    return {
      source: current?.source ?? "file",
      fingerprint: current === null ? "" : keyIdOf(current.key),
      keyFile,
      createdAt,
      archivedKeys: this.#archived().length,
      problem: null,
    };
  }

  /**
   * Replaces the canonical key with a fresh random one. The old key is archived
   * first, so envelopes it sealed stay readable until a verify pass retires it.
   * Refuses in environment or memory mode, where there is no file to replace.
   */
  rotate(): { previousKeyId: string; currentKeyId: string } {
    if (this.#memoryKey !== null) {
      throw new SecretEnvelopeError(
        "this keyring is memory-backed and cannot be rotated",
        "secret-key-invalid",
      );
    }
    if (this.#envKey() !== null) {
      throw new SecretEnvelopeError(
        `the key is supplied by ${ENV_NAMES[0]}; rotate it where that secret is managed`,
        "secret-key-invalid",
      );
    }
    const previous = this.currentIfPresent();
    if (previous === null) {
      // Nothing sealed yet: creating the first key *is* the rotation.
      const created = this.current();
      return { previousKeyId: keyIdOf(created.key), currentKeyId: keyIdOf(created.key) };
    }
    this.#archive(previous.key);
    const next = randomBytes(SECRET_KEY_BYTES);
    this.#writeCanonical(next);
    return { previousKeyId: keyIdOf(previous.key), currentKeyId: keyIdOf(next) };
  }

  /** Retires archived keys that no stored envelope names any more. */
  retireArchived(keepIds: ReadonlySet<string>): string[] {
    const removed: string[] = [];
    for (const candidate of this.#archived()) {
      const id = keyIdOf(candidate.key);
      if (keepIds.has(id)) continue;
      try {
        fs.unlinkSync(path.join(this.#archiveDir, `${id}.key`));
        removed.push(id);
      } catch {
        // A key file another process already removed is retired either way.
      }
    }
    return removed;
  }

  /**
   * Copies an environment-supplied key into the canonical file, so the
   * installation owns a key it can rotate. It does not and cannot remove the
   * variable; the answer says so.
   */
  adopt(): { keyFile: string; fingerprint: string; variableStillWins: boolean } {
    const fromEnv = this.#envKey();
    if (fromEnv === null) {
      throw new SecretEnvelopeError(
        `no ${ENV_NAMES[0]} is set; there is nothing to adopt`,
        "secret-key-invalid",
      );
    }
    const fingerprint = keyIdOf(fromEnv.key);
    const existing = this.#readKeyFile(this.#canonical, "secret-key-invalid");
    if (existing !== null) {
      if (keyIdOf(existing) !== fingerprint) {
        throw new SecretEnvelopeError(
          `a different key already exists at ${this.#canonical}; refusing to overwrite it`,
          "secret-key-invalid",
        );
      }
    } else {
      this.#writeCanonical(fromEnv.key);
    }
    return { keyFile: this.#canonical, fingerprint, variableStillWins: true };
  }

  #envKey(): Candidate | null {
    for (const name of ENV_NAMES) {
      const value = this.#env[name];
      if (value === undefined || value.trim().length === 0) continue;
      try {
        return { key: decodeKeyMaterial(value), source: "environment", keyFile: null };
      } catch (error) {
        // A set-but-invalid override is a configuration error; falling back to
        // the file would hide a typo behind a key that still works today.
        throw new SecretEnvelopeError(
          `${name} is set but invalid: ${error instanceof Error ? error.message : String(error)}`,
          "secret-key-invalid",
        );
      }
    }
    return null;
  }

  #readKeyFile(file: string, code: SecretEnvelopeError["code"]): Buffer | null {
    let text: string;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new SecretEnvelopeError(`the secret key file ${file} is unreadable`, code);
    }
    try {
      return decodeKeyMaterial(text);
    } catch (error) {
      throw new SecretEnvelopeError(
        `the secret key file ${file} is invalid: ${error instanceof Error ? error.message : String(error)}`,
        code,
      );
    }
  }

  #archived(): Candidate[] {
    let names: string[];
    try {
      names = fs.readdirSync(this.#archiveDir);
    } catch {
      return [];
    }
    const found: Candidate[] = [];
    for (const name of names.sort()) {
      if (!name.endsWith(".key")) continue;
      const file = path.join(this.#archiveDir, name);
      try {
        const key = this.#readKeyFile(file, "secret-key-invalid");
        if (key !== null) found.push({ key, source: "file", keyFile: file });
      } catch {
        // A damaged archived key must not take every read down; the envelope
        // that needs it reports itself unreadable instead.
      }
    }
    return found;
  }

  #archive(key: Buffer): void {
    const file = path.join(this.#archiveDir, `${keyIdOf(key)}.key`);
    fs.mkdirSync(this.#archiveDir, { recursive: true, mode: 0o700 });
    try {
      fs.writeFileSync(file, `${key.toString("base64")}\n`, { mode: 0o600, flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw new SecretEnvelopeError(
          `the previous secret key could not be archived at ${file}`,
          "secret-key-invalid",
        );
      }
    }
  }

  #createCanonical(): Buffer {
    const key = randomBytes(SECRET_KEY_BYTES);
    const directory = path.dirname(this.#canonical);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    try {
      // `wx` makes the first writer the winner: two processes starting at once
      // must not end up sealing under two different keys.
      fs.writeFileSync(this.#canonical, `${key.toString("base64")}\n`, {
        mode: 0o600,
        flag: "wx",
      });
      fs.chmodSync(this.#canonical, 0o600);
      return key;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw new SecretEnvelopeError(
          `the secret key could not be created at ${this.#canonical}`,
          "secret-key-invalid",
        );
      }
      const existing = this.#readKeyFile(this.#canonical, "secret-key-invalid");
      if (existing === null) {
        throw new SecretEnvelopeError(
          `the secret key file ${this.#canonical} disappeared while it was being created`,
          "secret-key-invalid",
        );
      }
      return existing;
    }
  }

  #writeCanonical(key: Buffer): void {
    const directory = path.dirname(this.#canonical);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temporary = `${this.#canonical}.new-${process.pid}-${Date.now()}`;
    fs.writeFileSync(temporary, `${key.toString("base64")}\n`, { mode: 0o600 });
    fs.renameSync(temporary, this.#canonical);
    fs.chmodSync(this.#canonical, 0o600);
  }
}
