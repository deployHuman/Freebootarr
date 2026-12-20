/**
 * Refusal shapes shared by the ZIP reader, the streaming extractor and the
 * extraction loop, so a refusal code and its wording are built in one place.
 */

import { errnoOf } from "../../errors.js";
import type { ImportRefusal, ImportRefusalReport } from "../types.js";

/**
 * A refusal code for a write that failed during extraction.
 *
 * A full disk is its own answer — retrying the same archive elsewhere is the
 * fix, not renaming an entry — and everything else stays the entry-level
 * refusal it was.
 */
export function writeRefusalFor(error: unknown): ImportRefusal {
  return errnoOf(error) === "ENOSPC" ? "no-space" : "archive-entry-unsafe";
}

export type EntryRefusal = { readonly ok: false; readonly refusal: ImportRefusalReport };

export function damagedEntry(archivePath: string, name: string, detail: string): EntryRefusal {
  return {
    ok: false,
    refusal: {
      path: archivePath,
      code: "archive-damaged",
      message: `archive entry "${name}" ${detail}`,
    },
  };
}
