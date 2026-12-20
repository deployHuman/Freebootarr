/**
 * The classic-ZIP central directory reader: one record at a time, bounded by
 * the declared entry count, so a crafted end record cannot make the reader
 * allocate the whole directory before a single signature is checked.
 */

import { promises as fs } from "node:fs";
import type { FileHandle } from "node:fs/promises";

import { displaySafe } from "../../text/names.js";
import type { UnpackLimits } from "../archive-policy.js";
import type { ImportRefusal } from "../types.js";

export const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;
export const LOCAL_HEADER_BYTES = 30;
const CENTRAL_HEADER_BYTES = 46;
const END_HEADER_BYTES = 22;
const ZIP64_SIZE_MARKER = 0xffffffff;
const ZIP64_COUNT_MARKER = 0xffff;
const LINK_MODE = 0xa000;
/** The most one central record can occupy: its header plus three 16-bit length runs. */
const CENTRAL_RECORD_BOUND_BYTES = CENTRAL_HEADER_BYTES + 3 * 0xffff;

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

export interface CentralEntry {
  readonly name: string;
  readonly encrypted: boolean;
  readonly method: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly crc32: number;
  readonly localHeaderOffset: number;
  readonly externalAttributes: number;
}

export type ArchiveRead =
  | { readonly ok: true; readonly records: readonly CentralEntry[] }
  | { readonly ok: false; readonly code: ImportRefusal; readonly message: string };

export async function readExactly(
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

export function isLink(entry: CentralEntry): boolean {
  return ((entry.externalAttributes >>> 16) & 0xf000) === LINK_MODE;
}

export async function readArchive(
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

export async function openArchive(archivePath: string): Promise<FileHandle | null> {
  try {
    return await fs.open(archivePath, "r");
  } catch {
    return null;
  }
}
