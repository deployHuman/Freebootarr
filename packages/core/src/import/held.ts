/**
 * Held copies: what an upgrade keeps, and the one delete in this module.
 *
 * An upgrade never deletes the copy it replaces: `plan.ts` renames it to
 * `<libraryRoot>/.held/<target relative>/<mtimeMs>-<size>`. That is what makes
 * a crash between the hold and the finalize recoverable, but nothing else ever
 * shrinks the tree. This sweep is the only delete path in `import/`, and it
 * deletes nothing but an expired hold under `.held`: never a library file,
 * never a link, never a directory that still has content, and never a hold
 * whose library target is missing — after a crash between hold and finalize,
 * that hold is the only complete copy left. It also refuses to follow a hold
 * that resolves outside `.held`, and a retention of `0` disables it entirely.
 *
 * The clock and every filesystem call are injectable so a test can pin the age
 * of a hold and observe what a dry run would have removed. The real defaults
 * are `Date.now` and `node:fs`.
 */

import { promises as fs, type Stats } from "node:fs";
import { errnoOf, isMissing, messageOf } from "../errors.js";
import path from "node:path";

import { CONFIG } from "../config/index.js";
import { loggerFor } from "../logs/root.js";
import type { Settings } from "../settings.js";
import { isWithinRoot } from "./guard.js";
import {
  HOLD_DIRECTORY,
  METADATA_WRITE_HOLD_DIRECTORY,
  TAG_REPAIR_HOLD_DIRECTORY,
  holdTimestampPath,
  isHoldTimestamp,
} from "./target.js";
import { MS_PER_DAY } from "../time.js";


/**
 * The retention window a sweep uses, resolved once from effective settings.
 *
 * This is the one home for the resolution: `recovery.retention_days` is the
 * settings key, `CONFIG.recovery.retentionDays` is the code default, and a
 * caller that needs the number reads it here rather than re-deriving it. The
 * route, the import poll job and the recovery cleanup all ask; before this
 * existed each had its own copy of the same three lines, which is how a job
 * and an operator's manual sweep start disagreeing about what "expired" means.
 */
export function heldRetentionDays(settings: Pick<Settings, "recovery">): number {
  const configured = settings.recovery.retention_days;
  const value =
    typeof configured === "number" && Number.isFinite(configured)
      ? configured
      : CONFIG.recovery.retentionDays.default;
  // Anything that is not a positive finite count keeps every hold. Retention
  // is a delete path, so an unreadable setting fails in the safe direction.
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** Why a hold was kept, removed, or refused. Every entry carries one. */
export type HeldSweepReason =
  | "retained"
  | "only-copy"
  | "expired"
  | "disabled"
  | "refused";

/** What was wrong with a hold the sweep will not touch. */
export type HeldRefusalDetail =
  | "not-regular"
  | "outside-root"
  | "misplaced"
  | "unreadable"
  | "unlink-failed";

/** One entry found under `.held`. */
export interface HeldCopy {
  /** The hold's own path, under `<libraryRoot>/.held`. */
  readonly path: string;
  /** The library file the hold belongs to: the hold directory's path, rejoined under the library root. */
  readonly target: string;
  /** Modification time from `lstat`, never from the clock. */
  readonly mtimeMs: number;
  readonly sizeBytes: number;
}

/** One classified hold. `detail` is set only when `reason` is `refused`. */
export interface HeldSweepEntry extends HeldCopy {
  readonly reason: HeldSweepReason;
  readonly detail?: HeldRefusalDetail;
}

export interface HeldSweepResult {
  /** True when nothing was removed: `removed` then means "would remove". */
  readonly dryRun: boolean;
  readonly removed: readonly HeldSweepEntry[];
  readonly kept: readonly HeldSweepEntry[];
  /** Holds the sweep refused to touch, with the rule that stopped it. */
  readonly refused: readonly HeldSweepEntry[];
  /** Non-fatal failures, such as a directory that could not be removed. */
  readonly warnings: readonly string[];
}

/**
 * The filesystem calls the walk needs. Injectable as a whole so a test can
 * count an `unlink` that must not happen; production uses every real default.
 */
export interface HeldFilesystem {
  readonly readdir: (directory: string) => Promise<readonly string[]>;
  readonly lstat: (file: string) => Promise<Stats>;
  readonly stat: (file: string) => Promise<Stats>;
  readonly realpath: (file: string) => Promise<string>;
  readonly unlink: (file: string) => Promise<void>;
  readonly rmdir: (directory: string) => Promise<void>;
}

/**
 * Whether a `.held` probe means there is no hold tree to sweep.
 *
 * A CIFS share whose host is unreachable can answer `EHOSTDOWN` for a missing
 * directory; treating that like `ENOENT` keeps the recurring poll from warning
 * every interval, and it is the safe direction because the sweep then deletes
 * nothing. Other errors still surface.
 */
function isAbsentHoldRoot(error: unknown): boolean {
  const code = errnoOf(error);
  return isMissing(error) || code === "EHOSTDOWN";
}

const REAL_FILESYSTEM: HeldFilesystem = {
  readdir: (directory) => fs.readdir(directory),
  lstat: (file) => fs.lstat(file),
  stat: (file) => fs.stat(file),
  realpath: (file) => fs.realpath(file),
  unlink: (file) => fs.unlink(file),
  rmdir: (directory) => fs.rmdir(directory),
};

export interface HeldCopiesOptions {
  readonly operations?: Partial<HeldFilesystem>;
}

export interface HeldSweepOptions extends HeldCopiesOptions {
  /** Apply removals; the default reports what would be removed and touches nothing. */
  readonly apply?: boolean;
  /** Days a hold is kept; defaults to the code default, `0` keeps every hold. */
  readonly retentionDays?: number;
  readonly now?: () => number;
}


function composed(operations: Partial<HeldFilesystem> | undefined): HeldFilesystem {
  return { ...REAL_FILESYSTEM, ...operations };
}

/** The caps a hold walk inherits from the library walk, so `.held` cannot outgrow a scan. */
interface HeldWalkBounds {
  readonly maxFiles: number;
  readonly maxDepth: number;
  /** Why the walk stopped early, so the caller can say a cap fired. */
  stopped: "max-files" | "max-depth" | null;
}

async function walkHeld(
  holdRoot: string,
  libraryRoot: string,
  current: string,
  files: HeldFilesystem,
  out: HeldCopy[],
  bounds: HeldWalkBounds,
  depth: number,
): Promise<void> {
  // A hold tree is written by this process, so it is shaped like the library
  // it mirrors: walking it past the scan's own depth and file caps would make
  // one absurd tree the sweep's problem. Past a cap the walk stops; it never
  // guesses at what it did not read.
  if (depth > bounds.maxDepth) {
    bounds.stopped ??= "max-depth";
    return;
  }
  if (out.length >= bounds.maxFiles) {
    bounds.stopped ??= "max-files";
    return;
  }
  const names = await files.readdir(current);
  for (const name of names) {
    // Tag-repair and metadata-write backups have their own layout and retention;
    // treating them as upgrade holds names a bogus target and makes them unprunable.
    if (
      depth === 0 &&
      (name === TAG_REPAIR_HOLD_DIRECTORY || name === METADATA_WRITE_HOLD_DIRECTORY)
    ) {
      continue;
    }
    if (out.length >= bounds.maxFiles) {
      bounds.stopped ??= "max-files";
      return;
    }
    const full = path.join(current, name);
    let info: Stats;
    try {
      info = await files.lstat(full);
    } catch (error) {
      // It vanished between the listing and the stat: nothing to report.
      if (isMissing(error)) continue;
      throw error;
    }
    if (info.isDirectory()) {
      await walkHeld(holdRoot, libraryRoot, full, files, out, bounds, depth + 1);
      continue;
    }
    if (isHoldTimestamp(name)) continue;
    // A symlink is a leaf, never followed: it is reported and the sweep
    // refuses it, because its target may be anywhere.
    //
    // The hold's *directory* is the target's relative path; the file's own name
    // is the `<mtimeMs>-<size>` stamp. Reading the whole relative path as the
    // target would name `<library>/<target>/<stamp>`, which never exists, and
    // every hold would look like the only copy.
    const relative = path.relative(holdRoot, full);
    out.push({
      path: full,
      target: path.join(libraryRoot, path.dirname(relative)),
      mtimeMs: info.mtimeMs,
      sizeBytes: info.size,
    });
  }
}

/**
 * Every hold under `<libraryRoot>/.held`, read-only.
 *
 * A missing `.held` is an empty result, not an error: a library that never
 * upgraded has nothing to sweep. Directories are walked; symlinks are reported
 * as entries and never descended, so a link cannot make this read outside the
 * tree. A non-directory `.held` (including a symlink) reports nothing.
 *
 * The walk carries the scan's own `library.max_files` and `library.max_depth`:
 * the sweep exists to reclaim a folder this process wrote, and a tree deeper or
 * larger than a scan would ever produce is not one to enumerate in full.
 */
export async function heldCopies(
  libraryRoot: string,
  options: HeldCopiesOptions = {},
): Promise<readonly HeldCopy[]> {
  const files = composed(options.operations);
  const holdRoot = path.join(libraryRoot, HOLD_DIRECTORY);
  let rootInfo: Stats;
  try {
    rootInfo = await files.lstat(holdRoot);
  } catch (error) {
    if (isAbsentHoldRoot(error)) return [];
    throw error;
  }
  if (!rootInfo.isDirectory()) return [];

  const copies: HeldCopy[] = [];
  const bounds: HeldWalkBounds = {
    maxFiles: CONFIG.library.maxFiles.default,
    maxDepth: CONFIG.library.maxDepth.default,
    stopped: null,
  };
  await walkHeld(holdRoot, libraryRoot, holdRoot, files, copies, bounds, 0);
  if (bounds.stopped !== null) {
    // A hold tree this process wrote cannot legitimately reach these caps, so a
    // capped sweep is a fact a person needs, not a silent short answer.
    loggerFor("import.held").warn("hold sweep stopped at a cap", {
      holdRoot,
      stopped: bounds.stopped,
      copies: copies.length,
      maxFiles: bounds.maxFiles,
      maxDepth: bounds.maxDepth,
    });
  }
  return copies.sort((left, right) => left.path.localeCompare(right.path));
}

/**
 * Remove the emptied chain above a hold, stopping at `.held`.
 *
 * `rmdir` refuses a non-empty directory by itself, which is the second guard:
 * only directories this sweep has just emptied are removed, and never `.held`.
 */
async function pruneEmptyDirectories(
  files: HeldFilesystem,
  holdRoot: string,
  start: string,
  warnings: string[],
): Promise<void> {
  const root = path.resolve(holdRoot);
  let current = path.resolve(start);
  while (current !== root && isWithinRoot(root, current)) {
    let names: readonly string[];
    try {
      names = await files.readdir(current);
    } catch (error) {
      if (isMissing(error)) {
        current = path.dirname(current);
        continue;
      }
      warnings.push(`the hold directory "${current}" could not be read: ${messageOf(error)}`);
      return;
    }
    if (names.length > 0) return;
    try {
      await files.rmdir(current);
    } catch (error) {
      if (!isMissing(error)) {
        warnings.push(`the emptied hold directory "${current}" could not be removed: ${messageOf(error)}`);
        return;
      }
    }
    current = path.dirname(current);
  }
}

async function inspectRoot(
  files: HeldFilesystem,
  libraryRoot: string,
  holdRoot: string,
): Promise<HeldSweepEntry | null> {
  let info: Stats;
  try {
    info = await files.lstat(holdRoot);
  } catch (error) {
    if (isAbsentHoldRoot(error)) return null;
    throw error;
  }
  if (!info.isDirectory()) {
    return {
      path: holdRoot,
      target: libraryRoot,
      mtimeMs: info.mtimeMs,
      sizeBytes: info.size,
      reason: "refused",
      detail: "not-regular",
    };
  }
  const [realLibrary, realHold] = await Promise.all([
    files.realpath(libraryRoot),
    files.realpath(holdRoot),
  ]);
  if (!isWithinRoot(realLibrary, realHold)) {
    return {
      path: holdRoot,
      target: libraryRoot,
      mtimeMs: info.mtimeMs,
      sizeBytes: info.size,
      reason: "refused",
      detail: "outside-root",
    };
  }
  return null;
}

/**
 * Prune expired holds under `<libraryRoot>/.held`.
 *
 * Classification rules, in order:
 *
 * 1. a hold that is not a regular file, sits directly in `.held`, or resolves
 *    outside it is `refused` and never followed or deleted;
 * 2. `retentionDays` of `0` keeps everything (`disabled`);
 * 3. a hold younger than the window is `retained`;
 * 4. a hold whose library target is gone is `only-copy` and never pruned;
 * 5. an older hold whose target still exists is `expired`.
 *
 * Only `expired` holds are unlinked, and only in apply mode; an emptied hold
 * directory is then removed upwards, never past `.held`. `fs.rm` on a
 * directory is not used at all.
 */
export async function sweepHeldCopies(
  libraryRoot: string,
  options: HeldSweepOptions = {},
): Promise<HeldSweepResult> {
  const files = composed(options.operations);
  const now = options.now ?? Date.now;
  const apply = options.apply === true;
  const configured = options.retentionDays ?? CONFIG.recovery.retentionDays.default;
  const retentionDays = Number.isFinite(configured) && configured > 0 ? configured : 0;
  const retentionMs = retentionDays * MS_PER_DAY;

  const holdRoot = path.join(libraryRoot, HOLD_DIRECTORY);
  const removed: HeldSweepEntry[] = [];
  const kept: HeldSweepEntry[] = [];
  const refused: HeldSweepEntry[] = [];
  const warnings: string[] = [];

  const rootProblem = await inspectRoot(files, libraryRoot, holdRoot);
  if (rootProblem !== null) {
    refused.push(rootProblem);
    return { dryRun: !apply, removed, kept, refused, warnings };
  }

  const copies = await heldCopies(libraryRoot, { operations: files });
  if (copies.length === 0) return { dryRun: !apply, removed, kept, refused, warnings };
  const realHoldRoot = await files.realpath(holdRoot);
  const at = now();

  for (const copy of copies) {
    const relative = path.relative(holdRoot, copy.path);
    if (relative.split(path.sep).length < 2) {
      refused.push({ ...copy, reason: "refused", detail: "misplaced" });
      continue;
    }

    let info: Stats;
    try {
      info = await files.lstat(copy.path);
    } catch (error) {
      refused.push({ ...copy, reason: "refused", detail: "unreadable" });
      continue;
    }
    if (!info.isFile()) {
      refused.push({ ...copy, reason: "refused", detail: "not-regular" });
      continue;
    }

    let real: string;
    try {
      real = await files.realpath(copy.path);
    } catch (error) {
      refused.push({ ...copy, reason: "refused", detail: "unreadable" });
      continue;
    }
    if (!isWithinRoot(realHoldRoot, real) || real === realHoldRoot) {
      refused.push({ ...copy, reason: "refused", detail: "outside-root" });
      continue;
    }

    const entry: HeldSweepEntry = { ...copy, mtimeMs: info.mtimeMs, sizeBytes: info.size, reason: "retained" };
    if (retentionDays === 0) {
      kept.push({ ...entry, reason: "disabled" });
      continue;
    }
    const markerPath = holdTimestampPath(copy.path);
    let heldAt = info.mtimeMs; // Compatibility for copies held before timestamps were recorded.
    try {
      const marker = await files.lstat(markerPath);
      if (!marker.isFile()) {
        refused.push({ ...entry, reason: "refused", detail: "not-regular" });
        continue;
      }
      heldAt = marker.mtimeMs;
    } catch (error) {
      if (!isMissing(error)) {
        refused.push({ ...entry, reason: "refused", detail: "unreadable" });
        continue;
      }
    }
    if (at - heldAt < retentionMs) {
      kept.push(entry);
      continue;
    }

    try {
      if (!(await files.lstat(copy.target)).isFile()) {
        kept.push({ ...entry, reason: "only-copy" });
        continue;
      }
    } catch (error) {
      if (isMissing(error)) {
        // The crash window: the old copy was held and the new one never took
        // the target name, so this hold is the only complete copy there is.
        kept.push({ ...entry, reason: "only-copy" });
      } else {
        refused.push({ ...entry, reason: "refused", detail: "unreadable" });
      }
      continue;
    }

    if (!apply) {
      removed.push({ ...entry, reason: "expired" });
      continue;
    }

    try {
      await files.unlink(copy.path);
    } catch (error) {
      refused.push({ ...entry, reason: "refused", detail: "unlink-failed" });
      continue;
    }
    removed.push({ ...entry, reason: "expired" });
    try {
      await files.unlink(markerPath);
    } catch (error) {
      if (!isMissing(error)) warnings.push(`the hold timestamp "${markerPath}" could not be removed: ${messageOf(error)}`);
    }
    await pruneEmptyDirectories(files, holdRoot, path.dirname(copy.path), warnings);
  }

  return { dryRun: !apply, removed, kept, refused, warnings };
}
