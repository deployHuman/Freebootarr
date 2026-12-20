/** Link/move helpers shared by restore and its displacement path. */

import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

import { errnoOf, isMissing } from "../errors.js";
import { restoreBackupAtomic } from "../fs/atomic.js";
import { reserveUniqueFile } from "../fs/lstat.js";
import { holdPathFor, holdTimestampPath } from "../import/target.js";

export async function freeHoldPath(
  root: string,
  targetPath: string,
  stat: { mtimeMs: number; size: number },
): Promise<string> {
  const base = holdPathFor(root, targetPath, { mtimeMs: stat.mtimeMs, size: stat.size });
  return reserveUniqueFile(base, `hold path for "${targetPath}"`);
}

function copyFileAtomic(source: string, target: string): Promise<void> {
  return restoreBackupAtomic(source, target, "recovery");
}

/**
 * Link the current target into the hold directory, then remove the target
 * name. A cross-device `.held` falls back to a copy + unlink, the same shape
 * the restore itself uses, so the previous bytes are never discarded first.
 */
export async function moveTargetToHold(target: string, holdPath: string): Promise<void> {
  await fs.mkdir(path.dirname(holdPath), { recursive: true });
  try {
    await fs.link(target, holdPath);
  } catch (error) {
    if (errnoOf(error) !== "EXDEV") throw error;
    await copyFileAtomic(target, holdPath);
  }
  try {
    await fs.unlink(target);
  } catch (error) {
    if (!isMissing(error)) {
      await fs.unlink(holdPath).catch(() => undefined);
    }
    throw error;
  }
  const marker = holdTimestampPath(holdPath);
  const temporary = `${marker}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, "", { flag: "wx", mode: 0o600 });
    await fs.rename(temporary, marker);
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
  }
}

/** Move a held/backup file onto a name that has just been vacated. */
export async function moveSourceIntoPlace(source: string, target: string): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  try {
    await fs.link(source, target);
  } catch (error) {
    if (errnoOf(error) !== "EXDEV") throw error;
    await copyFileAtomic(source, target);
  }
  try {
    await fs.unlink(source);
  } catch (error) {
    if (!isMissing(error)) {
      await fs.unlink(target).catch(() => undefined);
      throw error;
    }
  }
}

export async function moveHeldBack(holdPath: string, target: string): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  try {
    await fs.link(holdPath, target);
  } catch (error) {
    if (errnoOf(error) !== "EXDEV") throw error;
    await copyFileAtomic(holdPath, target);
  }
  await fs.unlink(holdPath).catch(() => undefined);
  await fs.rm(holdTimestampPath(holdPath), { force: true }).catch(() => undefined);
}
