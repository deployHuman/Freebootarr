/** Chunk conversion and streaming AES-256-GCM decryption with trailing-tag buffering. */

import { createDecipheriv } from "node:crypto";
import { Transform } from "node:stream";
import { BACKUP_TAG_BYTES, BackupCryptoError } from "../crypto.js";
import { toError } from "../../errors.js";
import { BackupStateError } from "./types.js";

export function toBuffer(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (typeof value === "string") return Buffer.from(value, "utf8");
  throw new BackupStateError("invalid", "the archive stream produced an unsupported chunk");
}

export function makeDecryptTransform(key: Buffer, iv: Buffer, aad: Buffer): Transform {
  const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: BACKUP_TAG_BYTES });
  decipher.setAAD(aad);
  let pending = Buffer.alloc(0);
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      try {
        const data = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
        if (data.length <= BACKUP_TAG_BYTES) {
          pending = Buffer.from(data);
          callback();
          return;
        }
        const body = data.subarray(0, data.length - BACKUP_TAG_BYTES);
        pending = Buffer.from(data.subarray(data.length - BACKUP_TAG_BYTES));
        const output = decipher.update(body);
        if (output.length > 0) this.push(output);
        callback();
      } catch (error) {
        callback(toError(error));
      }
    },
    flush(callback) {
      try {
        if (pending.length !== BACKUP_TAG_BYTES) {
          throw new BackupStateError("invalid", "the state archive ends before its authentication tag");
        }
        decipher.setAuthTag(pending);
        const output = decipher.final();
        if (output.length > 0) this.push(output);
        callback();
      } catch (error) {
        if (error instanceof BackupCryptoError || error instanceof BackupStateError) callback(error);
        else {
          callback(
            new BackupCryptoError(
              "wrong-passphrase",
              "the backup passphrase is wrong or the state archive is damaged",
            ),
          );
        }
      }
    },
  });
}
