/**
 * What an archive may contain, decided once for both readers.
 *
 * Two readers exist: the in-process ZIP reader trusts the archive's central
 * directory, and the external-tool adapter trusts a listing a program printed.
 * They read different sources but they must refuse the same archives — a set
 * one reader imports and the other calls a bomb is a policy that exists twice,
 * and the copy that wins is whichever reader happened to run. So the *facts*
 * stay per-reader and the *rules* live here: one order, one set of bounds, one
 * wording for each refusal.
 *
 * The rules are, in this order:
 *
 * 1. one encrypted file refuses the archive — a set with a locked member cannot
 *    be imported as content, and this process never prompts for a password;
 * 2. entry count, total inflated size and per-entry size and expansion ratio
 *    are caps on the whole set, because a bomb is a property of the set;
 * 3. a link and an unsafe name refuse the *entry* and the others still plan.
 *
 * Directories are not content: they cost nothing, they are never planned and
 * they never trip an entry rule.
 */

import { displaySafe } from "../text/names.js";
import { entryNameProblem, normalizeEntryName } from "./entry-name.js";
import type { ImportRefusalReport } from "./types.js";

/**
 * The bounds an unpack must stay inside.
 *
 * They come from `CONFIG.import` through `unpackLimitsFromConfig`, which is the
 * only place that multiplies a published megabyte by `BYTES_PER_MB`.
 */
export interface UnpackLimits {
  readonly maxEntries: number;
  readonly maxTotalBytes: number;
  readonly maxEntryBytes: number;
  readonly maxRatio: number; // uncompressed / compressed, per entry
}

/** One entry as its reader sees it, before any rule is applied. */
export interface ArchiveEntryFacts {
  /** The name the source gave, with either separator. Normalised here. */
  readonly rawName: string;
  /** Inflated size; a directory carries zero. */
  readonly sizeBytes: number;
  /** Compressed size, or zero when the source cannot say. */
  readonly packedBytes: number;
  readonly isDirectory: boolean;
  readonly isLink: boolean;
  readonly isEncrypted: boolean;
}

/** An entry the rules allow, with the name the walk of the output folder sees. */
export interface PlannableArchiveEntry {
  /** Index into the facts array the caller passed, so the reader can find its own record. */
  readonly index: number;
  readonly relativeName: string;
}

export interface ArchiveReview {
  /**
   * Set when the whole archive must be refused — an encrypted member or a
   * tripped cap. A reader stops here; nothing is extracted.
   */
  readonly fatal: ImportRefusalReport | null;
  /** Per-entry refusals. The caller returns them and still plans the rest. */
  readonly refusals: readonly ImportRefusalReport[];
  /** The entries that may be planned, in the order the source listed them. */
  readonly plan: readonly PlannableArchiveEntry[];
}

/** The one wording for an unsafe entry, shared by the rules and by extraction. */
export function entryRefusal(
  archivePath: string,
  rawName: string,
  problem: string,
): ImportRefusalReport {
  return {
    path: archivePath,
    code: "archive-entry-unsafe",
    message: `archive entry "${displaySafe(rawName)}" ${problem}`,
  };
}

/** The one wording for a bound that was tripped, used by the rules and by extraction. */
export function capRefusal(archivePath: string, detail: string): ImportRefusalReport {
  return { path: archivePath, code: "archive-cap", message: `"${archivePath}" ${detail}` };
}

export function reviewArchive(
  archivePath: string,
  entries: readonly ArchiveEntryFacts[],
  limits: UnpackLimits,
): ArchiveReview {
  const files = entries.filter((entry) => !entry.isDirectory);

  const encrypted = files.find((entry) => entry.isEncrypted);
  if (encrypted !== undefined) {
    return {
      fatal: {
        path: archivePath,
        code: "archive-unsupported",
        message: `"${archivePath}" holds the encrypted entry "${displaySafe(encrypted.rawName)}"; this process decrypts nothing, so the archive cannot be unpacked here`,
      },
      refusals: [],
      plan: [],
    };
  }

  if (files.length === 0) {
    // "Packed" with nothing inside is not a release; both readers answer the
    // same way, so a zero-entry ZIP and an empty listing are one refusal.
    return {
      fatal: {
        path: archivePath,
        code: "archive-damaged",
        message: `"${archivePath}" holds no files; it is not a complete archive`,
      },
      refusals: [],
      plan: [],
    };
  }

  const fatal = (detail: string): ArchiveReview => ({
    fatal: capRefusal(archivePath, detail),
    refusals: [],
    plan: [],
  });

  if (files.length > limits.maxEntries) {
    return fatal(`holds ${files.length} entries; the cap is ${limits.maxEntries}`);
  }
  const total = files.reduce((sum, entry) => sum + entry.sizeBytes, 0);
  if (total > limits.maxTotalBytes) {
    return fatal(`unpacks to ${total} bytes in total; the cap is ${limits.maxTotalBytes} bytes`);
  }
  for (const entry of files) {
    const name = displaySafe(entry.rawName);
    if (entry.sizeBytes > limits.maxEntryBytes) {
      return fatal(
        `entry "${name}" is ${entry.sizeBytes} bytes uncompressed; the cap is ${limits.maxEntryBytes} bytes per entry`,
      );
    }
    if (entry.packedBytes > limits.maxEntryBytes) {
      return fatal(
        `entry "${name}" stores ${entry.packedBytes} compressed bytes; the cap is ${limits.maxEntryBytes} bytes per entry`,
      );
    }
    if (entry.packedBytes > 0 && entry.sizeBytes / entry.packedBytes > limits.maxRatio) {
      const ratio = (entry.sizeBytes / entry.packedBytes).toFixed(1);
      return fatal(`entry "${name}" expands ${ratio} times; the cap is ${limits.maxRatio} times per entry`);
    }
  }

  const refusals: ImportRefusalReport[] = [];
  const plan: PlannableArchiveEntry[] = [];
  entries.forEach((entry, index) => {
    if (entry.isDirectory) return;
    if (entry.isLink) {
      refusals.push(
        entryRefusal(archivePath, entry.rawName, "is a symbolic or hard link; only regular files are unpacked"),
      );
      return;
    }
    const problem = entryNameProblem(entry.rawName);
    if (problem !== null) {
      refusals.push(entryRefusal(archivePath, entry.rawName, problem));
      return;
    }
    plan.push({ index, relativeName: normalizeEntryName(entry.rawName) });
  });

  return { fatal: null, refusals, plan };
}
