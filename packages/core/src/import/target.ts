/**
 * Where a placed file goes: the target name, the staged name beside it, and
 * the hold directory a replaced copy is renamed into.
 *
 * A hold is a rename inside the library root, never a copy followed by a
 * delete, so a stop after any step leaves one complete copy on disk.
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import type { FsPathDescription } from "../fs/roots.js";

/** The directory under the library root that holds replaced copies. */
export const HOLD_DIRECTORY = ".held";
/**
 * The subdirectory under `.held` where tag-repair backups live. It is not an
 * upgrade hold: its layout is different, and `heldCopies` must never classify
 * or sweep it as one.
 */
export const TAG_REPAIR_HOLD_DIRECTORY = "tag-repair";
/**
 * The subdirectory under `.held` where NFO/artwork write backups live. Like
 * tag-repair holds it has its own layout and undo journal, so `heldCopies` must
 * never classify or sweep it as an upgrade hold.
 */
export const METADATA_WRITE_HOLD_DIRECTORY = "metadata-write";
const HOLD_TIMESTAMP_PREFIX = ".freebootarr-held-at-";

export function holdTimestampPath(hold: string): string {
  return path.join(path.dirname(hold), HOLD_TIMESTAMP_PREFIX + path.basename(hold));
}

export function isHoldTimestamp(name: string): boolean {
  return name.startsWith(HOLD_TIMESTAMP_PREFIX);
}

export function relativeWithin(root: string, target: string): string | null {
  const relative = path.relative(root, target);
  if (relative === "" || relative === "..") return null;
  if (relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
  return relative;
}

/**
 * `<libraryRoot>/.held/<target relative to the library root>`: one folder per
 * target, so every held copy of a path can be found without a database row and
 * a crash between holding and placing has a place to look. A dot directory is
 * not scanned as library content.
 */
export function holdDirectoryFor(libraryRoot: string, target: string): string {
  const relative = relativeWithin(libraryRoot, target);
  if (relative === null) {
    throw new RangeError(`"${target}" is not inside the library root "${libraryRoot}"`);
  }
  return path.join(libraryRoot, HOLD_DIRECTORY, relative);
}

/**
 * `<holdDirectoryFor>/<modified time in ms>-<size>`.
 *
 * The suffix comes from the copy being held, never from the clock: planning the
 * same replacement twice derives the same path, so a retry cannot create a
 * second hold. New holds get a separate retention timestamp at placement.
 */
export function holdPathFor(
  libraryRoot: string,
  target: string,
  held: { readonly mtimeMs: number; readonly size: number },
): string {
  return path.join(
    holdDirectoryFor(libraryRoot, target),
    `${Math.floor(held.mtimeMs)}-${held.size}`,
  );
}

/**
 * The staged name a replacement is written to first: beside the target, dot
 * prefixed and not a media extension, so a scan ignores a file a crash left
 * behind and the final name never holds a partial copy.
 */
export function upgradeTemporaryFor(target: string): string {
  return path.join(
    path.dirname(target),
    `.freebootarr-upgrade-${path.basename(target)}.partial`,
  );
}

/** Injectable so a test can prove the cross-device refusal without a second mount. */
export interface PlanOperations {
  /** The device id holding a path, or null when it cannot be known. */
  readonly deviceOf?: (file: string) => Promise<number | null>;
  /** The mount targets this process sees; read once per plan. */
  readonly mountTargets?: () => Promise<readonly string[]>;
  /** The library root's access facts; injectable so a spec can prove a read-only refusal. */
  readonly rootFacts?: (directory: string) => Promise<FsPathDescription>;
}

export async function deviceOfPath(file: string): Promise<number | null> {
  try {
    return (await fs.stat(file)).dev;
  } catch {
    return null;
  }
}

export async function heldCopiesOf(libraryRoot: string, target: string): Promise<string[]> {
  try {
    return (await fs.readdir(holdDirectoryFor(libraryRoot, target)))
      .filter((name) => !isHoldTimestamp(name))
      .sort();
  } catch {
    // No hold folder means nothing was ever held for this target.
    return [];
  }
}
