/**
 * Shared filesystem probes used by recovery, import placement and library
 * writes.
 *
 * `lstat` has two legitimate callers: one that must distinguish "not there" from
 * a permission or I/O failure, and one that only asks "does this path exist?"
 * where any failure reads as absent. Both live here so the strict form is not
 * accidentally loosened by copying the lenient one.
 */

import { constants as fsConstants, promises as fs, type Stats } from "node:fs";

import { isMissing } from "../errors.js";

/** `O_NOFOLLOW`/`O_NONBLOCK` are absent on some platforms; zero is the fallback. */
const NOFOLLOW = typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0;
const NONBLOCK = typeof fsConstants.O_NONBLOCK === "number" ? fsConstants.O_NONBLOCK : 0;

/** Open a read-only descriptor without following links or blocking on pipes. */
export const SAFE_READ_FLAGS = fsConstants.O_RDONLY | NOFOLLOW | NONBLOCK;

/**
 * The first name of `base`, `base-1`, ... that does not exist yet. Bounded so a
 * directory that cannot accept a new entry refuses instead of looping.
 */
export async function reserveUniqueFile(base: string, label: string): Promise<string> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const candidate = attempt === 0 ? base : `${base}-${attempt}`;
    if ((await lstatOrNullQuiet(candidate)) === null) return candidate;
  }
  throw new Error(`no free ${label} after 100 tries`);
}

/** `lstat`, with null only for "nothing at this path"; other errors rethrow. */
export async function lstatOrNull(file: string): Promise<Stats | null> {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/** `lstat`, with null for any error (existence probes that cannot act on detail). */
export async function lstatOrNullQuiet(file: string): Promise<Stats | null> {
  try {
    return await fs.lstat(file);
  } catch {
    return null;
  }
}

/**
 * Flush a file's bytes to disk. `mode "r+"` keeps organise's post-copy sync
 * writable, as its local copy was; every other caller only reads.
 */
export async function syncFile(file: string, mode: "r" | "r+" = "r"): Promise<void> {
  const handle = await fs.open(file, mode);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
