/**
 * Streaming extraction of one ZIP entry: the local header is checked against
 * the plan, then the payload is inflated into the output file while the
 * per-entry cap, expansion ratio, byte count and CRC-32 are enforced.
 */

import type { FileHandle } from "node:fs/promises";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createInflateRaw } from "node:zlib";

import { messageOf } from "../../errors.js";
import { displaySafe } from "../../text/names.js";
import { capRefusal, type UnpackLimits } from "../archive-policy.js";
import { normalizeEntryName } from "../entry-name.js";
import type { ImportRefusalReport } from "../types.js";
import type { PlannedEntry } from "./plan.js";
import { damagedEntry, writeRefusalFor, type EntryRefusal } from "./refusal.js";
import {
  LOCAL_HEADER_BYTES,
  LOCAL_SIGNATURE,
  readExactly,
  type CentralEntry,
} from "./zip-directory.js";

const STORED = 0;
const DEFLATED = 8;

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

/**
 * Fold one chunk into a running CRC-32.
 *
 * The streaming extractor never holds an entry whole, so the checksum has to
 * advance with the bytes it writes instead of being computed over a buffer
 * that does not exist.
 */
function crc32Update(crc: number, chunk: Uint8Array): number {
  let next = crc;
  for (const byte of chunk) {
    next = (CRC_TABLE[(next ^ byte) & 0xff] ?? 0) ^ (next >>> 8);
  }
  return next;
}

export type EntryPayload =
  | { readonly ok: true; readonly dataOffset: number }
  | EntryRefusal;

/** One read of the archive at a time: the cap is checked as bytes arrive, not after. */
const ENTRY_CHUNK_BYTES = 64 * 1024;

/**
 * Everything about an entry that can be judged without reading its payload.
 *
 * The declared sizes are checked here so a refused entry allocates nothing,
 * but a declaration is the archive's word: the stream re-checks what actually
 * arrives in `streamEntry`.
 */
export async function inspectEntry(
  handle: FileHandle,
  fileSize: number,
  archivePath: string,
  entry: PlannedEntry,
  record: CentralEntry,
  limits: UnpackLimits,
): Promise<EntryPayload> {
  const name = displaySafe(entry.relativeName);
  const header = Buffer.alloc(LOCAL_HEADER_BYTES);
  if (!(await readExactly(handle, header, record.localHeaderOffset, LOCAL_HEADER_BYTES))) {
    return damagedEntry(archivePath, name, "its local header is past the end of the archive");
  }
  if (header.readUInt32LE(0) !== LOCAL_SIGNATURE) {
    return damagedEntry(archivePath, name, "its local header does not start with a file signature");
  }
  const localFlags = header.readUInt16LE(6);
  if ((localFlags & 0x0001) !== 0) {
    return {
      ok: false,
      refusal: {
        path: archivePath,
        code: "archive-unsupported",
        message: `archive entry "${name}" is encrypted; this process decrypts nothing`,
      },
    };
  }
  const localMethod = header.readUInt16LE(8);
  if (localMethod !== entry.method) {
    return damagedEntry(
      archivePath,
      name,
      `its local header states compression method ${localMethod} where the plan states ${entry.method}`,
    );
  }
  if (entry.method !== STORED && entry.method !== DEFLATED) {
    return {
      ok: false,
      refusal: {
        path: archivePath,
        code: "archive-unsupported",
        message: `archive entry "${name}" uses compression method ${entry.method}; this build inflates stored and deflate entries only`,
      },
    };
  }
  const nameLength = header.readUInt16LE(26);
  const extraLength = header.readUInt16LE(28);
  const localName = Buffer.alloc(nameLength);
  if (!(await readExactly(handle, localName, record.localHeaderOffset + LOCAL_HEADER_BYTES, nameLength))) {
    return damagedEntry(archivePath, name, "its local header name is truncated");
  }
  if (normalizeEntryName(localName.toString("utf8")) !== entry.relativeName) {
    return damagedEntry(archivePath, name, "its local header names a different entry");
  }

  const dataOffset = record.localHeaderOffset + LOCAL_HEADER_BYTES + nameLength + extraLength;
  if (dataOffset + entry.compressedSize > fileSize) {
    return damagedEntry(archivePath, name, "its compressed data runs past the end of the archive");
  }
  if (entry.uncompressedSize > limits.maxEntryBytes) {
    return {
      ok: false,
      refusal: capRefusal(
        archivePath,
        `entry "${name}" is ${entry.uncompressedSize} bytes uncompressed; the cap is ${limits.maxEntryBytes} bytes per entry`,
      ),
    };
  }
  if (entry.compressedSize > limits.maxEntryBytes) {
    return {
      ok: false,
      refusal: capRefusal(
        archivePath,
        `entry "${name}" stores ${entry.compressedSize} compressed bytes; the cap is ${limits.maxEntryBytes} bytes per entry`,
      ),
    };
  }
  return { ok: true, dataOffset };
}

/** Why a stream stopped; the shapes keep a cap and an I/O failure apart. */
type StreamStop =
  | { readonly kind: "capped"; readonly refusal: ImportRefusalReport }
  | { readonly kind: "write"; readonly error: unknown }
  | { readonly kind: "read"; readonly error: unknown };

/**
 * Write the whole chunk, not whatever the descriptor took this time.
 *
 * `FileHandle.write` is allowed to write fewer bytes than it was given — the
 * same reason `readExactly` loops — and a short write here would leave a file
 * shorter than the entry while the CRC, computed over the chunk, still agreed
 * with the plan. A zero-byte write is a descriptor that cannot make progress
 * and is a write failure, never a reason to spin.
 */
async function writeAll(handle: FileHandle, buffer: Buffer): Promise<void> {
  let written = 0;
  while (written < buffer.length) {
    const { bytesWritten } = await handle.write(buffer, written, buffer.length - written);
    if (bytesWritten === 0) throw new Error("the file accepted no bytes");
    written += bytesWritten;
  }
}

export type StreamedEntry =
  | { readonly ok: true; readonly sizeBytes: number }
  | EntryRefusal;

/**
 * Stream one entry's payload from the archive into `out`.
 *
 * A 4K remux is 60–90 GB and `unpackMaxEntryMegabytes` defaults to 100 GiB, so
 * an entry cannot be buffered whole: the compressed bytes are read in chunks,
 * inflated through a stream and written as they arrive, with the running CRC
 * and byte count proving the entry the plan described. The per-entry and
 * expansion caps are enforced on the inflated bytes, because the declared size
 * is the archive's claim and not evidence.
 */
export async function streamEntry(
  archive: FileHandle,
  out: FileHandle,
  archivePath: string,
  name: string,
  entry: PlannedEntry,
  dataOffset: number,
  limits: UnpackLimits,
): Promise<StreamedEntry> {
  let crc = 0xffffffff;
  let compressed = 0;
  let produced = 0;
  // A property, not a local: the stop is set inside stream callbacks, where a
  // captured `let` would not narrow after the pipeline returns.
  const state: { stop: StreamStop | null } = { stop: null };

  const ratioCap =
    entry.compressedSize > 0
      ? Math.min(limits.maxEntryBytes, Math.floor(entry.compressedSize * limits.maxRatio))
      : limits.maxEntryBytes;

  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      produced += chunk.length;
      if (produced > limits.maxEntryBytes) {
        state.stop = {
          kind: "capped",
          refusal: capRefusal(
            archivePath,
            `entry "${name}" inflates past the ${limits.maxEntryBytes}-byte per-entry cap`,
          ),
        };
        callback(new Error("entry cap"));
        return;
      }
      if (produced > ratioCap) {
        state.stop = {
          kind: "capped",
          refusal: capRefusal(
            archivePath,
            `entry "${name}" expands past ${limits.maxRatio} times its ${entry.compressedSize} compressed bytes`,
          ),
        };
        callback(new Error("entry ratio"));
        return;
      }
      crc = crc32Update(crc, chunk);
      writeAll(out, chunk).then(
        () => callback(),
        (error: unknown) => {
          state.stop = { kind: "write", error };
          callback(error instanceof Error ? error : new Error(messageOf(error)));
        },
      );
    },
  });

  async function* payload(): AsyncGenerator<Buffer> {
    let remaining = entry.compressedSize;
    let at = dataOffset;
    while (remaining > 0) {
      const size = Math.min(remaining, ENTRY_CHUNK_BYTES);
      const chunk = Buffer.allocUnsafe(size);
      let read: number;
      try {
        read = (await archive.read(chunk, 0, size, at)).bytesRead;
      } catch (error) {
        state.stop = { kind: "read", error };
        throw error;
      }
      if (read === 0) return;
      at += read;
      remaining -= read;
      compressed += read;
      yield chunk.subarray(0, read);
    }
  }

  try {
    if (entry.method === STORED) await pipeline(Readable.from(payload()), sink);
    else await pipeline(Readable.from(payload()), createInflateRaw(), sink);
  } catch (error) {
    const stopped = state.stop;
    if (stopped !== null && stopped.kind === "capped") {
      return { ok: false, refusal: stopped.refusal };
    }
    if (stopped !== null && stopped.kind === "write") {
      return {
        ok: false,
        refusal: {
          path: archivePath,
          code: writeRefusalFor(stopped.error),
          message: `archive entry "${name}" could not be written: ${messageOf(stopped.error)}`,
        },
      };
    }
    // A failed read of the archive is the caller's to classify, exactly as it
    // was when the whole payload was read in one call.
    if (stopped !== null && stopped.kind === "read") throw stopped.error;
    return damagedEntry(archivePath, name, `does not inflate: ${messageOf(error)}`);
  }

  if (compressed !== entry.compressedSize) {
    return damagedEntry(archivePath, name, "its compressed data is truncated");
  }
  if (produced !== entry.uncompressedSize) {
    return damagedEntry(
      archivePath,
      name,
      `inflates to ${produced} bytes where the plan states ${entry.uncompressedSize}`,
    );
  }
  const actual = (crc ^ 0xffffffff) >>> 0;
  if (actual !== entry.crc32) {
    return damagedEntry(
      archivePath,
      name,
      `inflates with CRC-32 0x${actual.toString(16)} where the plan states 0x${entry.crc32.toString(16)}`,
    );
  }
  return { ok: true, sizeBytes: produced };
}
