/** Validates and stages an uploaded state archive without touching live state. */

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { BYTES_PER_MB, CONFIG } from "../../config/index.js";
import { inspectDatabaseSnapshot } from "../../db.js";
import { messageOf } from "../../errors.js";
import { isRecord } from "../../json.js";
import { LATEST_VERSION, verifyMigrationHistory } from "../../migrations.js";
import { stateDir } from "../../paths.js";
import { BackupCryptoError, openStateArchiveHeader } from "../crypto.js";
import { makeDecryptTransform, toBuffer } from "./decrypt.js";
import { PayloadExtractor } from "./extract.js";
import {
  APPLYING_DIR,
  BackupStateError,
  MAX_HEADER_BYTES,
  PENDING_DIR,
  RESTORE_SUMMARY_FILE,
  STATE_PENDING_FORMAT,
  UPLOAD_PREFIX,
  type StateArchiveSummary,
  type StateRestoreResult,
} from "./types.js";

export async function restoreStateArchive(
  input: AsyncIterable<Buffer | Uint8Array | string>,
  options: {
    readonly passphrase: unknown;
    readonly dryRun?: boolean;
    readonly stateDir?: string;
    readonly maxBytes?: number;
  },
): Promise<StateRestoreResult> {
  const root = path.resolve(options.stateDir ?? stateDir());
  if (!fs.existsSync(root)) {
    throw new BackupStateError("io", `the state directory ${root} does not exist`);
  }
  const maxBytes = options.maxBytes ?? CONFIG.backup.maxStateArchiveMb.default * BYTES_PER_MB;

  const iterator = input[Symbol.asyncIterator]();
  let totalRaw = 0;
  let headerBytes: Buffer | null = null;
  let remainder: Buffer = Buffer.alloc(0);
  while (headerBytes === null) {
    const next = await iterator.next();
    if (next.done) throw new BackupStateError("invalid", "the state archive is empty");
    const chunk = toBuffer(next.value);
    totalRaw += chunk.length;
    if (totalRaw > maxBytes) {
      throw new BackupStateError("too-large", `the state archive exceeds ${maxBytes} bytes`);
    }
    remainder = remainder.length === 0 ? chunk : Buffer.concat([remainder, chunk]);
    const newline = remainder.indexOf(0x0a);
    if (newline !== -1) {
      if (newline > MAX_HEADER_BYTES) {
        throw new BackupStateError("invalid", "the state archive header is too large");
      }
      headerBytes = Buffer.from(remainder.subarray(0, newline));
      remainder = remainder.subarray(newline + 1);
      break;
    }
    if (remainder.length > MAX_HEADER_BYTES) {
      throw new BackupStateError("invalid", "the state archive header is too large");
    }
  }
  const context = await openStateArchiveHeader(headerBytes, options.passphrase);

  const uploadDir = await fsp.mkdtemp(path.join(root, UPLOAD_PREFIX));
  const payloadDir = path.join(uploadDir, "payload");
  await fsp.mkdir(payloadDir, { recursive: true, mode: 0o700 });
  const extractor = new PayloadExtractor(payloadDir);
  const cleanupUpload = async (): Promise<void> => {
    await extractor.dispose();
    await fsp.rm(uploadDir, { recursive: true, force: true });
  };

  async function* rawChunks(): AsyncGenerator<Buffer> {
    if (remainder.length > 0) yield remainder;
    for (;;) {
      const next = await iterator.next();
      if (next.done) break;
      const chunk = toBuffer(next.value);
      totalRaw += chunk.length;
      if (totalRaw > maxBytes) {
        throw new BackupStateError("too-large", `the state archive exceeds ${maxBytes} bytes`);
      }
      yield chunk;
    }
  }

  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      extractor.consume(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)).then(
        () => callback(),
        (error: unknown) => callback(error instanceof Error ? error : new Error(String(error))),
      );
    },
    final(callback) {
      extractor.finish().then(
        () => callback(),
        (error: unknown) => callback(error instanceof Error ? error : new Error(String(error))),
      );
    },
  });

  try {
    await pipeline(
      Readable.from(rawChunks()),
      makeDecryptTransform(context.key, context.iv, context.aad),
      createGunzip(),
      sink,
    );
  } catch (error) {
    await cleanupUpload();
    if (error instanceof BackupCryptoError || error instanceof BackupStateError) throw error;
    const code = isRecord(error) && typeof error.code === "string" ? error.code : "";
    if (code.startsWith("Z_") || code === "ERR_ZLIB_INITIALIZATION_FAILED") {
      throw new BackupStateError("invalid", "the state archive payload is damaged or not gzip-compressed");
    }
    throw new BackupStateError(
      "invalid",
      `the state archive could not be read: ${messageOf(error)}`,
    );
  }

  const manifest = extractor.manifest;
  if (manifest === null) {
    await cleanupUpload();
    throw new BackupStateError("invalid", "the state archive payload has no manifest");
  }

  let databaseSchema: number;
  try {
    databaseSchema = inspectDatabaseSnapshot(path.join(payloadDir, "app.db"), verifyMigrationHistory);
  } catch (error) {
    await cleanupUpload();
    throw new BackupStateError(
      "corrupt-database",
      `the backup database failed validation: ${messageOf(error)}`,
    );
  }
  if (databaseSchema > LATEST_VERSION) {
    await cleanupUpload();
    throw new BackupStateError(
      "unsupported-version",
      `the backup database schema is v${databaseSchema}, newer than this build's v${LATEST_VERSION}`,
    );
  }
  if (databaseSchema !== manifest.schemaVersion) {
    await cleanupUpload();
    throw new BackupStateError(
      "corrupt-database",
      `the backup manifest says schema v${manifest.schemaVersion} but the database is v${databaseSchema}`,
    );
  }

  const totalBytes = manifest.files.reduce((sum, file) => sum + file.size, 0);
  const summary: StateArchiveSummary = {
    createdAt: manifest.createdAt,
    schemaVersion: manifest.schemaVersion,
    files: manifest.files.length,
    bytes: totalBytes,
    omitted: manifest.omitted,
    environmentNotes: manifest.environmentNotes,
    notes: manifest.notes,
  };

  if (options.dryRun === true) {
    await cleanupUpload();
    return { dryRun: true, summary, staged: false, restartRequired: false };
  }

  const pending = path.join(root, PENDING_DIR);
  const applying = path.join(root, APPLYING_DIR);
  if (fs.existsSync(pending) || fs.existsSync(applying)) {
    await cleanupUpload();
    throw new BackupStateError(
      "restore-pending",
      "a state restore is already staged; restart the server before staging another",
    );
  }

  try {
    await fsp.writeFile(
      path.join(uploadDir, RESTORE_SUMMARY_FILE),
      `${JSON.stringify({ format: STATE_PENDING_FORMAT, version: 1, summary })}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
    await fsp.rename(uploadDir, pending);
  } catch (error) {
    await cleanupUpload();
    throw error;
  }
  return { dryRun: false, summary, staged: true, restartRequired: true };
}
