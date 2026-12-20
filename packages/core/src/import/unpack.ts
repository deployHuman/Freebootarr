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

import path from "node:path";

import { BYTES_PER_MB, CONFIG } from "../config/index.js";
import type { UnpackLimits } from "./archive-policy.js";
import { ALLOWED } from "./guard.js";
import type { ImportRefusalReport } from "./types.js";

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

export type { ArchiveKind } from "./unpack/format.js";
export {
  ARCHIVE_EXTENSIONS,
  classifyArchive,
  isFirstArchiveVolume,
  packedRelease,
} from "./unpack/format.js";
export type { PlannedEntry, UnpackPlan } from "./unpack/plan.js";
export { planUnpack } from "./unpack/plan.js";
export type { UnpackedFile, UnpackExtraction } from "./unpack/extract.js";
export { extractUnpacked } from "./unpack/extract.js";
export { writeRefusalFor } from "./unpack/refusal.js";
