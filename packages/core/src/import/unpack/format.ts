/**
 * Archive recognition before any extraction: the magic numbers, the download
 * client's packed-release suffixes and the first-volume rule.
 *
 * Only classic ZIP is read by this pipeline; the other kinds are named so the
 * caller can tell the operator what arrived, and are refused by the planner.
 */

import { promises as fs } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

import { MEDIA_EXTENSIONS } from "../guard.js";

export type ArchiveKind = "zip" | "rar" | "7z" | "tar" | "gzip" | "bzip2" | "xz" | "unknown";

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

/** The tar magic is the five bytes at offset 257 of its 512-byte header. */
const TAR_MAGIC_OFFSET = 257;
const TAR_MAGIC_END = 262;
/** Enough of a file to hold any of the magic numbers above, tar's header included. */
const CLASSIFY_HEAD_BYTES = 512;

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
