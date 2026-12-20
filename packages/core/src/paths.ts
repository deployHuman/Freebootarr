/**
 * Where this process keeps its state — and nothing else.
 *
 * These two functions are separate from `db.ts` on purpose. Five modules need
 * to know where the state directory is and never touch the connection:
 * `integrations/instance`, `jobs/store`, `logs/root`, `secrets/keyring` and
 * `wanted/store`. While the location lived in `db.ts`, every
 * one of them imported the module that owns the single SQLite writer, so "who
 * opens the database" could not be answered by reading an import list.
 *
 * `db.ts` re-exports both, so a caller sees no change; the split is about what
 * the import *means*. If a module needs a path, it says so by importing this
 * file.
 *
 * Both read `OVERTURE_*` first and `FREEBOOTARR_*` second, which is the
 * long-standing pairing: the first name is what the tree shipped with and a
 * deployment may still set it, and the second is the name a new install uses.
 * One home for that rule, and it is here.
 */

import path from "node:path";

function readEnv(primary: string, fallback: string): string | undefined {
  return process.env[primary] || process.env[fallback] || undefined;
}

export function stateDir(): string {
  return (
    readEnv("OVERTURE_STATE_DIR", "FREEBOOTARR_STATE_DIR") ??
    path.join(process.cwd(), ".state")
  );
}

export function dbPath(): string {
  return (
    readEnv("OVERTURE_DB", "FREEBOOTARR_DB") ??
    path.join(stateDir(), "app.db")
  );
}

/**
 * Where cached provider artwork lives.
 *
 * A directory of its own, not the state directory and never a media root: the
 * images are third-party bytes that a person may want to copy into a library
 * later, and keeping them separate means that copy is a file move, a backup can
 * include or skip them deliberately, and a read-only library needs no write
 * permission for posters to work.
 *
 * Blank or absent means `<state_dir>/artwork`, so a host install needs no
 * configuration; the image sets `FREEBOOTARR_ARTWORK_DIR` to its mounted
 * volume.
 */
export function artworkDir(): string {
  return (
    readEnv("OVERTURE_ARTWORK_DIR", "FREEBOOTARR_ARTWORK_DIR") ??
    path.join(stateDir(), "artwork")
  );
}
