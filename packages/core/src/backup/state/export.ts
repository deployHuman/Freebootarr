/** Streaming encrypted export of the full state archive. */

import { createCipheriv } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { BYTES_PER_MB, CONFIG } from "../../config/index.js";
import { snapshotDatabase } from "../../db.js";
import { artworkDir, dbPath, stateDir } from "../../paths.js";
import { BACKUP_TAG_BYTES, createStateArchiveHeader } from "../crypto.js";
import { collectState, type SourceFile } from "./collect.js";
import {
  BackupStateError,
  COPY_CHUNK_BYTES,
  STATE_PAYLOAD_FORMAT,
  STATE_PAYLOAD_VERSION,
  type StateArchiveExport,
  type StateArchiveManifest,
  type StateArchiveOptions,
  type StateArchiveSummary,
} from "./types.js";

export async function exportStateArchive(
  passphrase: string,
  options: StateArchiveOptions = {},
): Promise<StateArchiveExport> {
  const now = options.now ?? new Date();
  const context = await createStateArchiveHeader(passphrase, now);
  const root = path.resolve(options.stateDir ?? stateDir());
  const artRoot = path.resolve(options.artworkDir ?? artworkDir());
  const dbFile = path.resolve(dbPath());

  const workRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "freebootarr-state-export-"));
  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    try {
      fs.rmSync(workRoot, { recursive: true, force: true });
    } catch {
      // Temp cleanup is best-effort after the stream finishes or fails.
    }
  };

  try {
    const snapshot = path.join(workRoot, "app.db");
    const schemaVersion = snapshotDatabase(snapshot);
    const snapshotStat = fs.statSync(snapshot);

    const stagingRoot = path.join(workRoot, "state");
    fs.mkdirSync(stagingRoot, { recursive: true, mode: 0o700 });
    const collected = collectState(root, stagingRoot, dbFile, artRoot);

    const files: SourceFile[] = [
      {
        path: "app.db",
        source: snapshot,
        size: snapshotStat.size,
        mode: 0o600,
        mtimeMs: snapshotStat.mtimeMs,
      },
      ...collected.files,
    ];
    const maxFiles = CONFIG.backup.maxRestoreFiles.default;
    const maxUncompressed = CONFIG.backup.maxRestoreUncompressedMb.default * BYTES_PER_MB;
    let totalBytes = 0;
    for (const file of files) totalBytes += file.size;
    if (files.length > maxFiles) {
      throw new BackupStateError(
        "too-large",
        `the state directory has ${files.length} files; this build's restore bound is ${maxFiles}`,
      );
    }
    if (totalBytes > maxUncompressed) {
      throw new BackupStateError(
        "too-large",
        `the state snapshot is ${totalBytes} bytes; this build's restore bound is ${maxUncompressed}`,
      );
    }

    const manifest: StateArchiveManifest = {
      format: STATE_PAYLOAD_FORMAT,
      version: STATE_PAYLOAD_VERSION,
      createdAt: now.toISOString(),
      schemaVersion,
      files: files.map((file) => ({
        path: file.path,
        size: file.size,
        mode: file.mode,
        mtimeMs: file.mtimeMs,
      })),
      omitted: collected.omitted,
      environmentNotes: collected.environmentNotes,
      notes: collected.notes,
    };
    const manifestLine = Buffer.from(`${JSON.stringify(manifest)}\n`, "utf8");
    const summary: StateArchiveSummary = {
      createdAt: manifest.createdAt,
      schemaVersion,
      files: files.length,
      bytes: totalBytes,
      omitted: manifest.omitted,
      environmentNotes: manifest.environmentNotes,
      notes: manifest.notes,
    };

    async function* payloadChunks(): AsyncGenerator<Buffer> {
      yield manifestLine;
      for (const file of files) {
        if (file.size === 0) continue;
        const handle = await fsp.open(file.source, "r");
        try {
          let left = file.size;
          const buffer = Buffer.allocUnsafe(Math.min(COPY_CHUNK_BYTES, file.size));
          while (left > 0) {
            const wanted = Math.min(buffer.length, left);
            const { bytesRead } = await handle.read(buffer, 0, wanted, null);
            if (bytesRead <= 0) {
              throw new BackupStateError("io", `the state snapshot changed while reading ${file.path}`);
            }
            yield Buffer.from(buffer.subarray(0, bytesRead));
            left -= bytesRead;
          }
        } finally {
          await handle.close();
        }
      }
    }

    const payloadStream = Readable.from(payloadChunks());
    const gzip = createGzip({ level: 6 });
    const cipher = createCipheriv("aes-256-gcm", context.key, context.iv, {
      authTagLength: BACKUP_TAG_BYTES,
    });
    cipher.setAAD(context.aad);
    const encrypted = new PassThrough();
    const pipePromise = pipeline(payloadStream, gzip, cipher, encrypted);
    pipePromise.catch(() => {
      // The generator observes the same rejection through `encrypted`; this
      // guard only stops an unhandled rejection when the consumer disconnects.
    });

    const stream = Readable.from(
      (async function* (): AsyncGenerator<Buffer> {
        try {
          yield context.headerLine;
          for await (const chunk of encrypted) yield chunk as Buffer;
          await pipePromise;
          yield cipher.getAuthTag();
        } finally {
          encrypted.destroy();
          cleanup();
        }
      })(),
    );
    stream.on("close", cleanup);

    return { stream, header: context.header, summary };
  } catch (error) {
    cleanup();
    throw error;
  }
}
