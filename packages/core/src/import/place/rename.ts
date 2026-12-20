/**
 * Rename a path without ever replacing an occupied name.
 *
 * `fs.rename` silently overwrites on POSIX, which is the exact data loss this
 * module exists to prevent, so the rename is a link followed by an unlink: the
 * link fails with `EEXIST` while the name is taken, before anything is unlinked.
 * `EXDEV` is reported, never worked around — a cross-device "rename"
 * would have to copy and delete, and a delete is not a step this module has.
 */

import { promises as fs } from "node:fs";

import { fileIdentity, isExpectedFile } from "../identity.js";
import type { FileIdentity } from "../types.js";
import { describe } from "./errors.js";

export async function renameNoReplace(
  from: string,
  to: string,
  expected?: FileIdentity,
  beforeUnlink?: () => Promise<void>,
): Promise<{ ok: true } | { ok: false; reason: "taken" | "cross-device" | "changed" | "failed"; message: string }> {
  let identity: FileIdentity;
  try {
    const source = await fs.lstat(from);
    if (!source.isFile() || (expected !== undefined && !isExpectedFile(source, expected))) {
      return { ok: false, reason: "changed", message: `"${from}" no longer names the planned file` };
    }
    identity = fileIdentity(source);
    await fs.link(from, to);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") return { ok: false, reason: "taken", message: `"${to}" is occupied` };
    if (code === "EXDEV") {
      return {
        ok: false,
        reason: "cross-device",
        message: `"${from}" and "${to}" are on different filesystems`,
      };
    }
    return { ok: false, reason: "failed", message: describe(error) };
  }
  try {
    await beforeUnlink?.();
    const [current, linked] = await Promise.all([fs.lstat(from), fs.lstat(to)]);
    if (!isExpectedFile(current, identity) || !isExpectedFile(linked, identity)) {
      return { ok: false, reason: "changed", message: `"${from}" changed while it was linked` };
    }
    await fs.unlink(from);
  } catch (error) {
    // The new link may exist, but an unsuccessful verification or metadata
    // write never removes the old name.
    return { ok: false, reason: "failed", message: `"${from}" could not be released: ${describe(error)}` };
  }
  return { ok: true };
}
