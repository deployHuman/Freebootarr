/**
 * Whether the stat a caller just took is the file the scan recorded.
 *
 * The scan stores four facts about a file: `dev`, `ino`, `size` and `mtimeMs`.
 * Only two of them are durable, and the rule below is written around which two.
 *
 * **Size and modification time are the identity.** A different size is a
 * different file; a different mtime is a file that was written after the scan —
 * which is the thing every caller is actually asking ("is what I am about to
 * adopt, move or rewrite still what I looked at?"). Exact equality on both, not
 * a tolerance: these are values read from the same inode twice, and a tolerance
 * would silently accept a rewrite that happened to land nearby.
 *
 * **`dev` and `ino` are corroboration, not requirement.** On a local filesystem
 * they make the answer certain. On a network mount they are not stable: a CIFS
 * client synthesises an inode from what the server reports, and a reconnect — a
 * container restart, a dropped session — renumbers files on the share while
 * their bytes and timestamps are untouched. Measured on a real deployment: the
 * same file, the same `dev`, the same `mtimeMs` to the tenth of a microsecond,
 * the same size, and an inode that moved from 76 900 075 to 77 341 416 across a
 * restart. Requiring it refused 962 of 1 000 unchanged files as "changed since
 * the scan", which defeats the whole point of scanning a library today and
 * tidying it tomorrow.
 *
 * The trade-off is named rather than hidden: a file replaced by one of exactly
 * the same size with exactly the same mtime passes this check. That is the same
 * evidence `rsync` calls an unchanged file, and the alternative — refusing every
 * file on every network share — is not a safety property, it is a broken one.
 */

import type { Stats } from "node:fs";

import type { ScanFileIdentity } from "./scan-types.js";

/** True when the file on disk is the one the scan recorded and still unchanged. */
export function identityMatches(stat: Stats, expected: ScanFileIdentity): boolean {
  return (
    stat.isFile() &&
    stat.size === expected.sizeBytes &&
    stat.mtimeMs === expected.mtimeMs
  );
}

/** Whether `dev`/`ino` also agree, making an identity certain rather than well-evidenced. */
export function identityCorroborated(stat: Stats, expected: ScanFileIdentity): boolean {
  return stat.dev === expected.dev && stat.ino === expected.ino;
}
