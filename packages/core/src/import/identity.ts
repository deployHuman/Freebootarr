import { promises as fs, type Stats } from "node:fs";
import { isSameInode, isWithinRoot, safeSameContent } from "./guard.js";
import type { FileIdentity, ImportPlan, PlacementResult } from "./types.js";

export function fileIdentity(stat: Stats): FileIdentity {
  return { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs };
}

export function isExpectedFile(stat: Stats, expected: FileIdentity): boolean {
  return stat.isFile() && stat.dev === expected.dev && stat.ino === expected.ino &&
    stat.size === expected.size && stat.mtimeMs === expected.mtimeMs;
}

/** No write or inference from a file name or size alone during restart recovery. */
export async function placementStillMatches(
  roots: ImportPlan["roots"],
  source: string,
  placement: PlacementResult,
  expected: FileIdentity,
): Promise<boolean> {
  const { path: target, bytes } = placement;
  try {
    const [targetStat, realTarget] = await Promise.all([fs.lstat(target), fs.realpath(target)]);
    if (!targetStat.isFile() || targetStat.size !== bytes || bytes !== expected.size ||
      !isWithinRoot(roots.libraryRoot, realTarget) || realTarget !== target) return false;
    // A link or a move keeps the original inode, even when its source name
    // is gone. A copy needs the unchanged original to compare against.
    if (isExpectedFile(targetStat, expected)) return true;

    const [sourceStat, realSource] = await Promise.all([fs.lstat(source), fs.realpath(source)]);
    if (placement.how !== "copy" || !isExpectedFile(sourceStat, expected) ||
      !isWithinRoot(roots.downloadRoot, realSource)) return false;
    if (!isSameInode(sourceStat, targetStat) && !(await safeSameContent(source, target))) return false;
    const [sourceAfter, targetAfter] = await Promise.all([fs.lstat(source), fs.lstat(target)]);
    return isExpectedFile(sourceAfter, expected) &&
      isExpectedFile(targetAfter, fileIdentity(targetStat));
  } catch {
    return false;
  }
}
