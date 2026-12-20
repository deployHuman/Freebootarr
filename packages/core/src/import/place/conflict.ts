/**
 * Collision checks for a target that is unexpectedly present, and the single
 * process-wide lock that serialises the fallback rename.
 */

import { promises as fs, type Stats } from "node:fs";

import { isMissing } from "../../errors.js";
import { fileIdentity } from "../identity.js";
import { isSameInode, sameContent } from "../plan.js";
import type { Resolution } from "./types.js";

/**
 * Decide what an unexpectedly present target is. The target may vanish again
 * between the failing operation and this check, which is a retry, not a
 * refusal.
 */
export async function resolveConflict(
  source: string,
  target: string,
  sourceStat: Stats,
): Promise<Resolution> {
  let targetStat: Stats | null;
  try {
    targetStat = await fs.lstat(target);
  } catch (error) {
    return isMissing(error) ? { kind: "retry" } : { kind: "taken" };
  }
  if (targetStat === null || !targetStat.isFile()) return { kind: "taken" };
  const identity = fileIdentity(targetStat);
  if (isSameInode(sourceStat, targetStat)) return { kind: "adopted", how: "link", identity };
  if (targetStat.size === sourceStat.size) {
    try {
      if (await sameContent(source, target)) return { kind: "adopted", how: "copy", identity };
    } catch {
      // Unreadable is not identical: refuse rather than adopt on a guess.
      return { kind: "taken" };
    }
  }
  return { kind: "taken" };
}

/** One process-wide lock: the fallback rename is the only check-then-act left. */
let finalizeQueue: Promise<unknown> = Promise.resolve();

export function withFinalizeLock<T>(work: () => Promise<T>): Promise<T> {
  const next = finalizeQueue.then(work, work);
  finalizeQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

/**
 * Give a flushed temporary its final name when the filesystem cannot link it.
 * Absence is re-checked inside the lock; `rename` is only reached when nothing
 * is there.
 */
export function renameUnderLock(
  temporary: string,
  target: string,
  source: string,
  sourceStat: Stats,
): Promise<Resolution> {
  return withFinalizeLock(async () => {
    let present: Stats | null;
    try {
      present = await fs.lstat(target);
    } catch (error) {
      if (!isMissing(error)) throw error;
      present = null;
    }
    if (present === null) {
      await fs.rename(temporary, target);
      return { kind: "placed" };
    }
    return resolveConflict(source, target, sourceStat);
  });
}
