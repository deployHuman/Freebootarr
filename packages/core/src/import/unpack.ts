/**
 * Unpacking: decide whether an archive may be extracted, then extract it into
 * a caller-supplied temporary directory.
 *
 * The import pass treats an archive as the downloader's container, not as
 * content. This module never chooses a library target, never writes into the
 * library and has no delete step; the caller owns the temporary directory and
 * wipes it per attempt. What this module does own is the decision: a plan is
 * made from the ZIP central directory alone, so a refused archive is refused
 * before a byte is written, and every refusal names the entry or the bound
 * that tripped it.
 *
 * Only classic single-disk ZIP is read. RAR, 7z, tar and the standalone
 * compressors are recognised by `classifyArchive` so a caller can name them,
 * and then refused; zip64 and multi-disk archives are refused for the same
 * reason this module has no fallback reader. Encryption is refused because
 * this process decrypts nothing. Entry count, total size, per-entry size and
 * expansion ratio have caps so a decompression bomb cannot fill the disk or
 * the heap.
 *
 * Entry names are untrusted. Each is normalised to "/" separators and judged
 * component by component with the one shared rule, so an absolute name, a
 * parent segment, a link entry or a forbidden component becomes its own
 * `archive-entry-unsafe` refusal while the other entries still plan. Directory
 * entries are skipped silently, because nothing is written for them.
 *
 * Extraction re-checks everything it can. The archive is read again, each
 * planned entry is matched to its central record, the destination is resolved
 * once with `realpath`, every target is proven to stay inside it, and the entry
 * is streamed through an inflater into its file: the per-entry and expansion
 * caps are enforced as the inflated bytes arrive, and the byte count and CRC-32
 * must agree with the plan. A remux larger than memory still extracts, because
 * no step holds the entry whole. Files are created with the exclusive flag, so
 * an occupied name is a refusal and never an overwrite; a failed entry removes
 * its own partial file and the next entry still runs. A per-entry problem is
 * always a refusal, never a throw.
 *
 * The plan carries the archive path forward so extraction can read the bytes
 * it planned; no plan field ever names a library destination.
 */

import { promises as fs } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createInflateRaw } from "node:zlib";

import { errnoOf, messageOf } from "../errors.js";
import { isUnder } from "../fs/containment.js";
import { displaySafe } from "../text/names.js";
import {
  capRefusal,
  entryRefusal,
  reviewArchive,
  type ArchiveEntryFacts,
  type UnpackLimits,
} from "./archive-policy.js";
import { entryNameProblem, normalizeEntryName } from "./entry-name.js";
import { BYTES_PER_MB, CONFIG } from "../config/index.js";
import { ALLOWED, MEDIA_EXTENSIONS } from "./guard.js";
import type { ImportRefusal, ImportRefusalReport } from "./types.js";

export type ArchiveKind = "zip" | "rar" | "7z" | "tar" | "gzip" | "bzip2" | "xz" | "unknown";

/**
 * The one conversion from the config's units to the bytes and counts this
 * module bounds. `unpackMax*Megabytes` are megabytes by their published unit,
 * so a caller that multiplied them itself could disagree with `settings`.
 */
export function unpackLimitsFromConfig(): UnpackLimits {
  return {
    maxEntries: CONFIG.import.unpackMaxEntries.default,
    maxTotalBytes: CONFIG.import.unpackMaxTotalMegabytes.default * BYTES_PER_MB,
    maxEntryBytes: CONFIG.import.unpackMaxEntryMegabytes.default * BYTES_PER_MB,
    maxRatio: CONFIG.import.unpackMaxRatio.default,
  };
}

/**
 * True when an extracted file is one the import planner may place: a media
 * file, or one of the side files that travel with it. Anything else an archive
 * carried (a text file, an installer, artwork) is not part of the plan.
 */
export function isPlannableFile(relativeName: string): boolean {
  return ALLOWED.has(path.extname(relativeName).toLowerCase());
}

/**
 * Whether the filesystem holding the destination has room for a plan.
 *
 * `freeBytes` comes from `freeBytesAt`; null means the filesystem could not be
 * asked, and a check that cannot run must not block an import — extraction then
 * fails on its own and the refusal is recorded there. The margin is room the
 * operator keeps spare, so a full disk is not the next thing that happens.
 */
export function unpackSpaceRefusal(
  archivePath: string,
  neededBytes: number,
  freeBytes: number | null,
  marginBytes: number,
): ImportRefusalReport | null {
  if (freeBytes === null) return null;
  if (freeBytes - marginBytes >= neededBytes) return null;
  return {
    path: archivePath,
    code: "no-space",
    message: `"${archivePath}" unpacks to ${neededBytes} bytes and the destination has ${freeBytes} bytes free; ${marginBytes} bytes are kept spare`,
  };
}

/** The spare room the space check keeps free, resolved from the one config home. */
export function unpackSpaceMarginBytes(): number {
  return CONFIG.import.unpackMarginMegabytes.default * BYTES_PER_MB;
}

/**
 * A refusal code for a write that failed during extraction.
 *
 * A full disk is its own answer — retrying the same archive elsewhere is the
 * fix, not renaming an entry — and everything else stays the entry-level
 * refusal it was.
 */
export function writeRefusalFor(error: unknown): ImportRefusal {
  return errnoOf(error) === "ENOSPC" ? "no-space" : "archive-entry-unsafe";
}

/** The file suffixes a download client stores a packed release under. */
export const ARCHIVE_EXTENSIONS = [
  ".zip",
  ".rar",
  ".7z",
  ".tar",
  ".gz",
  ".tgz",
  ".bz2",
  ".xz",
] as const;

/** The first volume of a multi-part set, or any single-file archive. */
export function isFirstArchiveVolume(relativeName: string): boolean {
  const name = relativeName.toLowerCase();
  if (/\.7z\.001$/.test(name)) return true;
  if (/\.7z\.\d{3}$/.test(name)) return false;
  if (/\.part0*1\.rar$/.test(name)) return true;
  if (/\.part\d+\.rar$/.test(name)) return false;
  if (/\.r\d{2}$/.test(name)) return false;
  return true;
}

/**
 * Whether a download is a packed release: no media file at all, and at least
 * one archive. A set that already holds a media file is never unpacked — the
 * archive beside it is then a side file, not the content, and unpacking would
 * add files the downloader did not plan for.
 *
 * `archives` names the first volume of each set, because a decompressor is
 * given the first part and reads the rest itself; listing every `part02` beside
 * it would unpack the same set once per volume.
 */
export function packedRelease(
  files: readonly { readonly relativeName: string; readonly sourcePath: string }[],
): { readonly packed: boolean; readonly archives: readonly string[] } {
  const archives: string[] = [];
  for (const file of files) {
    const extension = path.extname(file.relativeName).toLowerCase();
    if ((MEDIA_EXTENSIONS as readonly string[]).includes(extension)) {
      return { packed: false, archives: [] };
    }
    if (
      (ARCHIVE_EXTENSIONS as readonly string[]).includes(extension) &&
      isFirstArchiveVolume(file.relativeName)
    ) {
      archives.push(file.sourcePath);
    }
  }
  return { packed: archives.length > 0, archives };
}

export interface PlannedEntry {
  readonly relativeName: string; // normalised, "/" separators, no leading slash
  readonly method: number; // zip compression method as stored
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly crc32: number;
}

export type UnpackPlan =
  | {
      readonly kind: "zip";
      readonly archivePath: string;
      readonly entries: readonly PlannedEntry[];
      readonly refusals: readonly ImportRefusalReport[];
    }
  | { readonly kind: "refused"; readonly refusal: ImportRefusalReport };

export interface UnpackedFile {
  readonly relativeName: string;
  readonly sizeBytes: number;
}

export type UnpackExtraction =
  | { readonly extracted: readonly UnpackedFile[]; readonly refusals: readonly ImportRefusalReport[] };

const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;
const LOCAL_HEADER_BYTES = 30;
const CENTRAL_HEADER_BYTES = 46;
const END_HEADER_BYTES = 22;
const ZIP64_SIZE_MARKER = 0xffffffff;
const ZIP64_COUNT_MARKER = 0xffff;
const STORED = 0;
const DEFLATED = 8;
const LINK_MODE = 0xa000;
/** The tar magic is the five bytes at offset 257 of its 512-byte header. */
const TAR_MAGIC_OFFSET = 257;
const TAR_MAGIC_END = 262;
/** Enough of a file to hold any of the magic numbers above, tar's header included. */
const CLASSIFY_HEAD_BYTES = 512;
/** The most one central record can occupy: its header plus three 16-bit length runs. */
const CENTRAL_RECORD_BOUND_BYTES = CENTRAL_HEADER_BYTES + 3 * 0xffff;

const MAGIC: readonly { readonly kind: ArchiveKind; readonly bytes: readonly number[] }[] = [
  { kind: "zip", bytes: [0x50, 0x4b, 0x03, 0x04] },
  { kind: "zip", bytes: [0x50, 0x4b, 0x05, 0x06] },
  { kind: "zip", bytes: [0x50, 0x4b, 0x07, 0x08] },
  { kind: "rar", bytes: [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07] },
  { kind: "7z", bytes: [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c] },
  { kind: "gzip", bytes: [0x1f, 0x8b] },
  { kind: "bzip2", bytes: [0x42, 0x5a, 0x68] },
  { kind: "xz", bytes: [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00] },
];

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

function startsWith(buffer: Buffer, bytes: readonly number[]): boolean {
  if (buffer.length < bytes.length) return false;
  return bytes.every((byte, index) => buffer.readUInt8(index) === byte);
}

function kindOf(head: Buffer): ArchiveKind {
  for (const magic of MAGIC) {
    if (startsWith(head, magic.bytes)) return magic.kind;
  }
  if (
    head.length >= TAR_MAGIC_END &&
    head.toString("latin1", TAR_MAGIC_OFFSET, TAR_MAGIC_END) === "ustar"
  ) {
    return "tar";
  }
  return "unknown";
}

/**
 * The kind is decided from the first `CLASSIFY_HEAD_BYTES` alone. A missing or unreadable
 * file is `unknown` rather than an error: the caller turns that into its own
 * refusal and no other caller has to catch a stat.
 */
export async function classifyArchive(archivePath: string): Promise<ArchiveKind> {
  let handle: FileHandle;
  try {
    handle = await fs.open(archivePath, "r");
  } catch {
    return "unknown";
  }
  try {
    const head = Buffer.alloc(CLASSIFY_HEAD_BYTES);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    return kindOf(head.subarray(0, bytesRead));
  } catch {
    return "unknown";
  } finally {
    await handle.close().catch(() => undefined);
  }
}

interface EndRecord {
  readonly diskNumber: number;
  readonly centralDisk: number;
  readonly entriesOnDisk: number;
  readonly totalEntries: number;
  readonly centralSize: number;
  readonly centralOffset: number;
  /** Absolute position of the end record; the central directory must end at or before it. */
  readonly position: number;
}

interface CentralEntry {
  readonly name: string;
  readonly encrypted: boolean;
  readonly method: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly crc32: number;
  readonly localHeaderOffset: number;
  readonly externalAttributes: number;
}

type ArchiveRead =
  | { readonly ok: true; readonly records: readonly CentralEntry[] }
  | { readonly ok: false; readonly code: ImportRefusal; readonly message: string };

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

async function readExactly(
  handle: FileHandle,
  target: Buffer,
  position: number,
  length: number,
): Promise<boolean> {
  let read = 0;
  while (read < length) {
    const { bytesRead } = await handle.read(target, read, length - read, position + read);
    if (bytesRead === 0) return false;
    read += bytesRead;
  }
  return true;
}

async function findEndRecord(handle: FileHandle, fileSize: number): Promise<EndRecord | null> {
  if (fileSize < END_HEADER_BYTES) return null;
  const tailLength = Math.min(fileSize, END_HEADER_BYTES + 0xffff);
  const tailStart = fileSize - tailLength;
  const tail = Buffer.alloc(tailLength);
  if (!(await readExactly(handle, tail, tailStart, tailLength))) return null;

  for (let index = tailLength - END_HEADER_BYTES; index >= 0; index -= 1) {
    if (tail.readUInt32LE(index) !== END_SIGNATURE) continue;
    const commentLength = tail.readUInt16LE(index + 20);
    if (index + END_HEADER_BYTES + commentLength !== tailLength) continue;
    return {
      diskNumber: tail.readUInt16LE(index + 4),
      centralDisk: tail.readUInt16LE(index + 6),
      entriesOnDisk: tail.readUInt16LE(index + 8),
      totalEntries: tail.readUInt16LE(index + 10),
      centralSize: tail.readUInt32LE(index + 12),
      centralOffset: tail.readUInt32LE(index + 16),
      position: tailStart + index,
    };
  }
  return null;
}

function damaged(archivePath: string, detail: string): ArchiveRead {
  return {
    ok: false,
    code: "archive-damaged",
    message: `"${archivePath}" ${detail}`,
  };
}

function isLink(entry: CentralEntry): boolean {
  return ((entry.externalAttributes >>> 16) & 0xf000) === LINK_MODE;
}

async function readArchive(
  handle: FileHandle,
  fileSize: number,
  archivePath: string,
  limits: UnpackLimits,
): Promise<ArchiveRead> {
  const end = await findEndRecord(handle, fileSize);
  if (end === null) {
    return damaged(
      archivePath,
      "has no end-of-central-directory record; it is not a complete ZIP archive",
    );
  }
  if (
    end.totalEntries === ZIP64_COUNT_MARKER ||
    end.entriesOnDisk === ZIP64_COUNT_MARKER ||
    end.centralSize === ZIP64_SIZE_MARKER ||
    end.centralOffset === ZIP64_SIZE_MARKER
  ) {
    return {
      ok: false,
      code: "archive-unsupported",
      message: `"${archivePath}" uses zip64 fields; this reader understands classic ZIP only, so the archive cannot be unpacked here`,
    };
  }
  if (end.diskNumber !== 0 || end.centralDisk !== 0) {
    return {
      ok: false,
      code: "archive-partial",
      message: `"${archivePath}" spans more than one disk and only one part is here; a part is missing, so the set is still arriving`,
    };
  }
  if (end.totalEntries > limits.maxEntries) {
    return {
      ok: false,
      code: "archive-cap",
      message: `"${archivePath}" holds ${end.totalEntries} entries; the cap is ${limits.maxEntries}`,
    };
  }
  if (end.centralOffset + end.centralSize > end.position) {
    return damaged(
      archivePath,
      `places its central directory past the end record; it is truncated or not a ZIP archive`,
    );
  }
  const directoryBound = limits.maxEntries * CENTRAL_RECORD_BOUND_BYTES + CENTRAL_HEADER_BYTES;
  if (end.centralSize > directoryBound) {
    return damaged(
      archivePath,
      `claims ${end.centralSize} bytes of central directory for ${end.totalEntries} entries, more than that many entries can occupy`,
    );
  }

  // The central directory is read record by record from the file. Allocating
  // the whole declared directory first would let a crafted EOCD ask for up to
  // the entries cap times the theoretical per-record maximum (hundreds of MiB)
  // before a single signature was checked; only one record's header and name
  // are ever held, both bounded.
  const directoryStart = end.centralOffset;
  const directoryEnd = end.centralOffset + end.centralSize;
  const header = Buffer.alloc(CENTRAL_HEADER_BYTES);
  const records: CentralEntry[] = [];
  let cursor = directoryStart;
  while (cursor < directoryEnd) {
    if (records.length >= end.totalEntries) {
      return damaged(
        archivePath,
        `holds more central records than the ${end.totalEntries} its end record states`,
      );
    }
    if (cursor + CENTRAL_HEADER_BYTES > directoryEnd) {
      return damaged(
        archivePath,
        `holds a truncated central record after ${records.length} entries`,
      );
    }
    if (!(await readExactly(handle, header, cursor, CENTRAL_HEADER_BYTES))) {
      return damaged(archivePath, "ends before its central directory does; it is truncated");
    }
    if (header.readUInt32LE(0) !== CENTRAL_SIGNATURE) {
      return damaged(
        archivePath,
        `has a central record ${records.length + 1} that does not start with a directory signature`,
      );
    }
    const nameLength = header.readUInt16LE(28);
    const extraLength = header.readUInt16LE(30);
    const commentLength = header.readUInt16LE(32);
    const recordEnd =
      cursor + CENTRAL_HEADER_BYTES + nameLength + extraLength + commentLength;
    if (recordEnd > directoryEnd) {
      return damaged(
        archivePath,
        `has a central record ${records.length + 1} that runs past the directory`,
      );
    }
    const flags = header.readUInt16LE(8);
    const method = header.readUInt16LE(10);
    const crc32 = header.readUInt32LE(16);
    const compressedSize = header.readUInt32LE(20);
    const uncompressedSize = header.readUInt32LE(24);
    const externalAttributes = header.readUInt32LE(38);
    const localHeaderOffset = header.readUInt32LE(42);
    const nameBytes = Buffer.allocUnsafe(nameLength);
    if (
      nameLength > 0 &&
      !(await readExactly(handle, nameBytes, cursor + CENTRAL_HEADER_BYTES, nameLength))
    ) {
      return damaged(archivePath, "ends before its central directory does; it is truncated");
    }
    const name = nameBytes.toString("utf8");

    if (
      compressedSize === ZIP64_SIZE_MARKER ||
      uncompressedSize === ZIP64_SIZE_MARKER ||
      localHeaderOffset === ZIP64_SIZE_MARKER
    ) {
      return {
        ok: false,
        code: "archive-unsupported",
        message: `"${archivePath}" stores entry "${displaySafe(name)}" with zip64 fields; this reader understands classic ZIP only, so the archive cannot be unpacked here`,
      };
    }
    if (localHeaderOffset + LOCAL_HEADER_BYTES > end.centralOffset) {
      return damaged(
        archivePath,
        `points entry "${displaySafe(name)}" at an offset outside the archive's file data`,
      );
    }

    records.push({
      name,
      encrypted: (flags & 0x0001) !== 0,
      method,
      compressedSize,
      uncompressedSize,
      crc32,
      localHeaderOffset,
      externalAttributes,
    });
    cursor = recordEnd;
  }
  if (records.length !== end.totalEntries) {
    return damaged(
      archivePath,
      `states ${end.totalEntries} entries but its central directory holds ${records.length}`,
    );
  }
  return { ok: true, records };
}

async function openArchive(archivePath: string): Promise<FileHandle | null> {
  try {
    return await fs.open(archivePath, "r");
  } catch {
    return null;
  }
}

/**
 * Decide the whole extraction without writing anything. The result is either a
 * plan whose entries are safe names with their stored sizes and checksum, or
 * one refusal that says why extraction must not start.
 */
export async function planUnpack(
  archivePath: string,
  limits: UnpackLimits,
): Promise<UnpackPlan> {
  const kind = await classifyArchive(archivePath);
  if (kind !== "zip") {
    const described = kind === "unknown" ? "not a recognised archive" : `a ${kind} archive`;
    return {
      kind: "refused",
      refusal: {
        path: archivePath,
        code: "archive-unsupported",
        message: `"${archivePath}" is ${described}; this build unpacks only classic ZIP archives`,
      },
    };
  }

  const handle = await openArchive(archivePath);
  if (handle === null) {
    return {
      kind: "refused",
      refusal: {
        path: archivePath,
        code: "archive-damaged",
        message: `"${archivePath}" starts like a ZIP archive but cannot be opened for reading`,
      },
    };
  }

  try {
    const stats = await handle.stat();
    const read = await readArchive(handle, stats.size, archivePath, limits);
    if (!read.ok) {
      return { kind: "refused", refusal: { path: archivePath, code: read.code, message: read.message } };
    }
    const facts: ArchiveEntryFacts[] = read.records.map((record) => ({
      rawName: record.name,
      sizeBytes: record.uncompressedSize,
      packedBytes: record.compressedSize,
      isDirectory: normalizeEntryName(record.name).endsWith("/"),
      isLink: isLink(record),
      isEncrypted: record.encrypted,
    }));
    const review = reviewArchive(archivePath, facts, limits);
    if (review.fatal !== null) return { kind: "refused", refusal: review.fatal };

    const entries: PlannedEntry[] = [];
    for (const allowed of review.plan) {
      const record = read.records[allowed.index];
      if (record === undefined) continue;
      entries.push({
        relativeName: allowed.relativeName,
        method: record.method,
        compressedSize: record.compressedSize,
        uncompressedSize: record.uncompressedSize,
        crc32: record.crc32,
      });
    }
    const refusals: ImportRefusalReport[] = [...review.refusals];
    return { kind: "zip", archivePath, entries, refusals };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

function indexRecords(records: readonly CentralEntry[]): Map<string, CentralEntry[]> {
  const index = new Map<string, CentralEntry[]>();
  for (const record of records) {
    const key = normalizeEntryName(record.name);
    const bucket = index.get(key);
    if (bucket === undefined) index.set(key, [record]);
    else bucket.push(record);
  }
  return index;
}

function takeRecord(
  index: Map<string, CentralEntry[]>,
  entry: PlannedEntry,
): CentralEntry | null {
  const bucket = index.get(entry.relativeName);
  if (bucket === undefined) return null;
  const at = bucket.findIndex(
    (record) =>
      record.method === entry.method &&
      record.compressedSize === entry.compressedSize &&
      record.uncompressedSize === entry.uncompressedSize &&
      record.crc32 === entry.crc32,
  );
  if (at < 0) return null;
  return bucket.splice(at, 1)[0] ?? null;
}

type EntryRefusal = { readonly ok: false; readonly refusal: ImportRefusalReport };

type EntryPayload =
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
async function inspectEntry(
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

type StreamedEntry =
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
async function streamEntry(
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

function damagedEntry(archivePath: string, name: string, detail: string): EntryRefusal {
  return {
    ok: false,
    refusal: {
      path: archivePath,
      code: "archive-damaged",
      message: `archive entry "${name}" ${detail}`,
    },
  };
}

type EntryOutcome =
  | { readonly ok: true; readonly file: UnpackedFile }
  | { readonly ok: false; readonly refusal: ImportRefusalReport };

async function extractEntry(
  handle: FileHandle,
  fileSize: number,
  archivePath: string,
  index: Map<string, CentralEntry[]>,
  entry: PlannedEntry,
  realRoot: string,
  limits: UnpackLimits,
): Promise<EntryOutcome> {
  const name = displaySafe(entry.relativeName);
  const problem = entryNameProblem(entry.relativeName);
  if (problem !== null) {
    return { ok: false, refusal: entryRefusal(archivePath, entry.relativeName, problem) };
  }
  const target = path.resolve(realRoot, entry.relativeName);
  if (!isUnder(realRoot, target) || target === realRoot) {
    return {
      ok: false,
      refusal: entryRefusal(archivePath, entry.relativeName, "resolves outside the extraction root"),
    };
  }
  const record = takeRecord(index, entry);
  if (record === null) {
    return {
      ok: false,
      refusal: damagedEntry(archivePath, name, "no longer matches its central record").refusal,
    };
  }

  await fs.mkdir(path.dirname(target), { recursive: true });
  const parentReal = await fs.realpath(path.dirname(target));
  if (!isUnder(realRoot, parentReal)) {
    return {
      ok: false,
      refusal: entryRefusal(archivePath, entry.relativeName, "resolves outside the extraction root"),
    };
  }

  const inspected = await inspectEntry(handle, fileSize, archivePath, entry, record, limits);
  if (!inspected.ok) return { ok: false, refusal: inspected.refusal };

  let out: FileHandle | null = null;
  let openError: unknown = null;
  try {
    out = await fs.open(target, "wx");
  } catch (error) {
    openError = error;
  }
  if (out === null) {
    const exists = (openError as { code?: unknown } | null)?.code === "EEXIST";
    return {
      ok: false,
      refusal: {
        path: archivePath,
        code: "archive-entry-unsafe",
        message: exists
          ? `archive entry "${name}" would write "${target}", but that name is already taken; nothing is overwritten`
          : `archive entry "${name}" could not be created: ${messageOf(openError)}`,
      },
    };
  }
  try {
    const streamed = await streamEntry(
      handle,
      out,
      archivePath,
      name,
      entry,
      inspected.dataOffset,
      limits,
    );
    await out.close();
    if (!streamed.ok) {
      // A refused entry removes its own partial file, so a failed extraction
      // leaves the destination exactly as it was.
      await fs.rm(target, { force: true }).catch(() => undefined);
      return { ok: false, refusal: streamed.refusal };
    }
    return { ok: true, file: { relativeName: entry.relativeName, sizeBytes: streamed.sizeBytes } };
  } catch (error) {
    await out.close().catch(() => undefined);
    await fs.rm(target, { force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * Extract a planned archive under `destination`, which the caller owns and
 * wipes per attempt. Every entry that fails becomes a refusal and the remaining
 * entries still run; nothing is ever overwritten.
 */
export async function extractUnpacked(
  plan: Extract<UnpackPlan, { kind: "zip" }>,
  destination: string,
  limits: UnpackLimits,
): Promise<UnpackExtraction> {
  const refusals: ImportRefusalReport[] = [];
  const extracted: UnpackedFile[] = [];

  const archivePath = plan.archivePath;
  if (archivePath === undefined) {
    return {
      extracted,
      refusals: [
        {
          path: "",
          code: "archive-damaged",
          message: "the plan names no archive, so there is nothing to extract",
        },
      ],
    };
  }

  await fs.mkdir(destination, { recursive: true });
  const realRoot = await fs.realpath(destination);

  const handle = await openArchive(archivePath);
  if (handle === null) {
    return {
      extracted,
      refusals: [
        {
          path: archivePath,
          code: "archive-damaged",
          message: `"${archivePath}" cannot be opened for reading`,
        },
      ],
    };
  }

  try {
    const stats = await handle.stat();
    const read = await readArchive(handle, stats.size, archivePath, limits);
    if (!read.ok) {
      return {
        extracted,
        refusals: [{ path: archivePath, code: read.code, message: read.message }],
      };
    }
    const index = indexRecords(read.records);

    for (const entry of plan.entries) {
      let outcome: EntryOutcome;
      try {
        outcome = await extractEntry(
          handle,
          stats.size,
          archivePath,
          index,
          entry,
          realRoot,
          limits,
        );
      } catch (error) {
        outcome = {
          ok: false,
          refusal: {
            path: archivePath,
            code: writeRefusalFor(error),
            message: `archive entry "${displaySafe(entry.relativeName)}" could not be extracted: ${messageOf(error)}`,
          },
        };
      }
      if (outcome.ok) extracted.push(outcome.file);
      else refusals.push(outcome.refusal);
    }
    return { extracted, refusals };
  } finally {
    await handle.close().catch(() => undefined);
  }
}
