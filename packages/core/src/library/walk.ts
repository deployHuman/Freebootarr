/**
 * A bounded, read-only walk of one library root.
 *
 * A library can be two hundred thousand files, so the walker is a cap first and
 * a reader second: it stops at `maxFiles`, at `maxDepth` and at the time budget,
 * and it takes an `AbortSignal` so a cancel ends it between files rather than
 * after the next album. Nothing here writes, and a symlink whose target leaves
 * the root is reported, never followed.
 *
 * The walk yields files, not albums. Identification groups them later, because
 * the rung that decides an album needs the whole folder — a track count cannot
 * be compared to a release one file at a time.
 */

import { promises as fs, type Stats } from "node:fs";
import path from "node:path";

import { isUnder } from "../fs/containment.js";
import { MEDIA_EXTENSIONS } from "../import/guard.js";

const MEDIA: ReadonlySet<string> = new Set(MEDIA_EXTENSIONS);

/** Dot directories hold holds, partials and tool state, never library content. */
function isHidden(name: string): boolean {
  return name.startsWith(".");
}

/**
 * The four facts a scan keeps from a `Stats`.
 *
 * A scan can hold `library.max_files` (200 000 by default) of these until the
 * walk finishes. The full `Stats` object is roughly a kilobyte and carries
 * times and modes nothing downstream reads, so a root-sized walk paid tens of
 * megabytes for fields no caller uses.
 */
export interface WalkedStat {
  readonly size: number;
  readonly dev: number;
  readonly ino: number;
  readonly mtimeMs: number;
}

export interface WalkedFile {
  readonly path: string;
  readonly stat: WalkedStat;
}

function walkStatOf(stat: Stats): WalkedStat {
  return { size: stat.size, dev: stat.dev, ino: stat.ino, mtimeMs: stat.mtimeMs };
}

export type WalkRefusalReason =
  | "symlink-outside-root"
  | "not-a-regular-file"
  | "unreadable-directory"
  | "unreadable-file";

export interface WalkRefusal {
  readonly path: string;
  readonly reason: WalkRefusalReason;
  readonly message: string;
}

export interface WalkOptions {
  readonly maxFiles: number;
  readonly maxDepth: number;
  readonly timeBudgetMs: number;
  readonly signal?: AbortSignal | undefined;
  readonly now?: (() => number) | undefined;
}

export interface WalkResult {
  readonly files: readonly WalkedFile[];
  readonly refusals: readonly WalkRefusal[];
  /** The cap that stopped the walk before every entry was read, if any. */
  readonly stopped: "max-files" | "max-depth" | "time-budget" | null;
}

function extensionOf(name: string): string {
  return path.extname(name).toLowerCase();
}

function isMedia(name: string): boolean {
  return MEDIA.has(extensionOf(name));
}

class WalkAbort extends Error {
  readonly stopped: "time-budget" | "max-files";

  constructor(stopped: "time-budget" | "max-files") {
    super(stopped);
    this.name = "WalkAbort";
    this.stopped = stopped;
  }
}

/**
 * Walk one resolved root and return every media file it contains.
 *
 * `root` must already be a real path: the caller resolves it once, so a
 * swapped symlink mid-walk cannot change what "inside the root" means.
 */
export async function walkLibraryRoot(
  root: string,
  options: WalkOptions,
): Promise<WalkResult> {
  const files: WalkedFile[] = [];
  const refusals: WalkRefusal[] = [];
  const visitedDirectories = new Set<string>();
  const visitedFiles = new Set<string>();
  const now = options.now ?? Date.now;
  const started = now();
  const signal = options.signal;
  let stopped: WalkResult["stopped"] = null;
  let depthStopped = false;

  const directories: { path: string; depth: number }[] = [{ path: root, depth: 0 }];
  visitedDirectories.add(root);

  try {
    while (directories.length > 0) {
      if (signal?.aborted) throw new DOMException("scan cancelled", "AbortError");
      if (now() - started > options.timeBudgetMs) throw new WalkAbort("time-budget");
      const current = directories.pop();
      if (current === undefined) break;

      let entries;
      try {
        entries = await fs.readdir(current.path, { withFileTypes: true });
      } catch (error) {
        refusals.push({
          path: current.path,
          reason: "unreadable-directory",
          message: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
      entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));

      for (const entry of entries) {
        if (signal?.aborted) throw new DOMException("scan cancelled", "AbortError");
        if (isHidden(entry.name)) continue;
        const full = path.join(current.path, entry.name);

        if (entry.isSymbolicLink()) {
          let real: string;
          try {
            real = await fs.realpath(full);
          } catch {
            refusals.push({
              path: full,
              reason: "symlink-outside-root",
              message: "the link could not be resolved",
            });
            continue;
          }
          if (!isUnder(root, real)) {
            refusals.push({
              path: full,
              reason: "symlink-outside-root",
              message: `the link resolves to ${real}, outside ${root}`,
            });
            continue;
          }
          let stat: Stats;
          try {
            stat = await fs.stat(real);
          } catch (error) {
            refusals.push({
              path: full,
              reason: "unreadable-file",
              message: error instanceof Error ? error.message : String(error),
            });
            continue;
          }
          if (stat.isDirectory()) {
            if (current.depth + 1 > options.maxDepth) {
              depthStopped = true;
            } else if (!visitedDirectories.has(real)) {
              visitedDirectories.add(real);
              directories.push({ path: real, depth: current.depth + 1 });
            }
          } else if (stat.isFile() && isMedia(real) && !visitedFiles.has(real)) {
            visitedFiles.add(real);
            files.push({ path: real, stat: walkStatOf(stat) });
            if (files.length >= options.maxFiles) throw new WalkAbort("max-files");
          } else if (!stat.isFile()) {
            refusals.push({
              path: full,
              reason: "not-a-regular-file",
              message: "the link does not point at a regular file or directory",
            });
          }
          continue;
        }

        if (entry.isDirectory()) {
          if (current.depth + 1 > options.maxDepth) {
            depthStopped = true;
            continue;
          }
          let real: string;
          try {
            real = await fs.realpath(full);
          } catch (error) {
            refusals.push({
              path: full,
              reason: "unreadable-directory",
              message: error instanceof Error ? error.message : String(error),
            });
            continue;
          }
          if (!isUnder(root, real) || visitedDirectories.has(real)) continue;
          visitedDirectories.add(real);
          directories.push({ path: real, depth: current.depth + 1 });
          continue;
        }

        if (!entry.isFile() || !isMedia(entry.name)) continue;
        let stat: Stats;
        try {
          stat = await fs.lstat(full);
        } catch (error) {
          refusals.push({
            path: full,
            reason: "unreadable-file",
            message: error instanceof Error ? error.message : String(error),
          });
          continue;
        }
        if (!stat.isFile() || visitedFiles.has(full)) continue;
        visitedFiles.add(full);
        files.push({ path: full, stat: walkStatOf(stat) });
        if (files.length >= options.maxFiles) throw new WalkAbort("max-files");
      }
    }
  } catch (error) {
    if (error instanceof WalkAbort) {
      stopped = error.stopped;
    } else {
      throw error;
    }
  }

  if (stopped === null && depthStopped) stopped = "max-depth";
  files.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  return { files, refusals, stopped };
}
