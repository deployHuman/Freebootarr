/**
 * Atomic file replacement primitives for sidecars, tags and recovery copies.
 *
 * Every writer creates a dot-prefixed temporary in the target directory, flushes
 * it, and renames it over the target, so a crash leaves either the old file or
 * the new one. The temporary name is never reused and is removed on failure.
 */

import { randomUUID } from "node:crypto";
import { constants as fsConstants, promises as fs } from "node:fs";
import path from "node:path";

import { syncFile } from "./lstat.js";

function temporaryPathFor(target: string, tag: string): string {
  return path.join(path.dirname(target), `.freebootarr-${tag}-${randomUUID()}.tmp`);
}

/** Copy one file into a new exclusive destination and flush it. */
export async function copyFileExclusive(source: string, target: string): Promise<void> {
  await fs.copyFile(source, target, fsConstants.COPYFILE_EXCL);
  await syncFile(target);
}

/** Write bytes through a flushed temporary and rename over the target. */
export async function writeFileAtomic(
  target: string,
  bytes: Uint8Array,
  tag: string,
): Promise<void> {
  const temporary = temporaryPathFor(target, tag);
  try {
    const handle = await fs.open(temporary, "wx");
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
  }
}

/** Copy a backup back through a flushed temporary and rename over the target. */
export async function restoreBackupAtomic(
  backup: string,
  target: string,
  tag: string,
): Promise<void> {
  const temporary = temporaryPathFor(target, tag);
  try {
    await copyFileExclusive(backup, temporary);
    await fs.rename(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
  }
}
