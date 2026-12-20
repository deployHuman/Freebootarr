import { randomUUID } from "node:crypto";
import { constants as fsConstants, promises as fs, type Stats } from "node:fs";
import path from "node:path";

import { errnoOf, messageOf } from "../../errors.js";
import { isWithinRoot, safeSameContent } from "../../import/guard.js";
import { realPathOfNearest } from "../../import/plan.js";
import { holdDirectoryFor, holdPathFor } from "../../import/target.js";
import { lstatOrNullQuiet, syncFile } from "../../fs/lstat.js";
import type { MoveRow } from "../../persist/library-moves.js";
import { MoveError } from "./types.js";

const LINK_FALLBACK_ERRORS: ReadonlySet<string> = new Set([
  "EXDEV",
  "EPERM",
  "ENOTSUP",
  "EMLINK",
  "EACCES",
]);

const HOLD_ATTEMPTS = 1_000;

export function moveIdentityMatches(stat: Stats, row: MoveRow): boolean {
  if (row.mechanism === "link") {
    return (
      stat.isFile() &&
      stat.dev === Number(row.dev) &&
      stat.ino === Number(row.ino) &&
      stat.size === Number(row.size_bytes) &&
      stat.mtimeMs === Number(row.mtime_ms)
    );
  }
  return stat.isFile() && stat.size === Number(row.size_bytes);
}

async function copyMove(from: string, to: string): Promise<"copy"> {
  const temp = path.join(
    path.dirname(to),
    `.freebootarr-organise-${randomUUID()}.partial`,
  );
  try {
    await fs.copyFile(from, temp, fsConstants.COPYFILE_EXCL);
    await syncFile(temp, "r+");
    try {
      await fs.link(temp, to);
    } catch (error) {
      const code = errnoOf(error);
      if (code === "EEXIST") throw new MoveError("target-exists", `"${to}" appeared during the copy`);
      // A filesystem that will not link in its own directory can still create
      // the final name exclusively; the temp stays until that name is whole.
      await fs.copyFile(temp, to, fsConstants.COPYFILE_EXCL);
      await syncFile(to, "r+");
    }
    await fs.unlink(temp).catch(() => undefined);
    const [sourceStat, targetStat] = await Promise.all([fs.stat(from), fs.stat(to)]);
    if (targetStat.size !== sourceStat.size || !(await safeSameContent(from, to))) {
      await fs.unlink(to).catch(() => undefined);
      throw new MoveError("move-failed", "the copy did not match its source");
    }
    await fs.unlink(from);
    return "copy";
  } finally {
    await fs.unlink(temp).catch(() => undefined);
  }
}

/** Link-then-unlink, or a flushed copy then unlink; never a replace. */
export async function moveNoReplace(from: string, to: string): Promise<"link" | "copy"> {
  await fs.mkdir(path.dirname(to), { recursive: true });
  try {
    await fs.link(from, to);
  } catch (error) {
    const code = errnoOf(error);
    if (code === "EEXIST") {
      throw new MoveError("target-exists", `"${to}" already exists; nothing is overwritten`);
    }
    if (code === null || !LINK_FALLBACK_ERRORS.has(code)) {
      throw new MoveError("move-failed", messageOf(error));
    }
    return copyMove(from, to);
  }
  try {
    await fs.unlink(from);
  } catch (error) {
    // The link is a second name for the same bytes. Removing it puts the tree
    // back where it was; the source is untouched.
    await fs.unlink(to).catch(() => undefined);
    throw new MoveError(
      "move-failed",
      `the source could not be removed after the link: ${messageOf(error)}`,
    );
  }
  return "link";
}

export async function uniqueHoldPath(root: string, target: string, stat: Stats): Promise<string> {
  const directory = holdDirectoryFor(root, target);
  const within = await realPathOfNearest(directory);
  if (!isWithinRoot(root, within)) {
    throw new MoveError("outside-root", `the hold directory "${directory}" resolves outside ${root}`);
  }
  const base = holdPathFor(root, target, { mtimeMs: stat.mtimeMs, size: stat.size });
  for (let attempt = 0; attempt < HOLD_ATTEMPTS; attempt += 1) {
    const candidate = attempt === 0 ? base : `${base}-${attempt}`;
    if ((await lstatOrNullQuiet(candidate)) === null) return candidate;
  }
  throw new MoveError("hold-failed", `no free hold path for "${target}" after ${HOLD_ATTEMPTS} tries`);
}
