/**
 * The ZIP plan: the central directory is reviewed by the shared archive policy
 * before any byte is written, so a refused archive is refused at plan time.
 */

import {
  reviewArchive,
  type ArchiveEntryFacts,
  type UnpackLimits,
} from "../archive-policy.js";
import { normalizeEntryName } from "../entry-name.js";
import type { ImportRefusalReport } from "../types.js";
import { classifyArchive } from "./format.js";
import { isLink, openArchive, readArchive } from "./zip-directory.js";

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
