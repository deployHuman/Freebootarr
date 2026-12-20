/**
 * The import sequence: plan → place → commit.
 *
 * The commit point is the caller's transaction, not the file copy. This module
 * deliberately stops after placement: it writes no database row and unpacks
 * no archive. A replacement stages the new file, holds the copy in place, and
 * finalizes the new name only after the preceding steps are verified.
 *
 * Dry-run is the default in the type and here, so a caller that forgets `mode`
 * gets a plan instead of bytes on disk. Refusals from both halves are returned
 * in one list: a system that logs only successes cannot be tuned or debugged.
 */

import { planImport } from "./plan.js";
import { placeImport, type PlaceOperations } from "./place.js";
import type { ImportMode, ImportRefusal, ImportRequest, ImportResult } from "./types.js";

export * from "./types.js";
export {
  MEDIA_EXTENSIONS,
  SIDECARS,
  isMediaPath,
  isVideoPath,
  isWithinRoot,
  subjectExpectationOf,
} from "./guard.js";
export * from "./unpack.js";
export * from "./tool.js";
export * from "./archive-policy.js";
export * from "./conservation.js";
// The `.held` directory: what a replacement left behind, and what a sweep may
// prune. Exported so a route, a command and a dashboard can all ask, rather
// than the sweep existing only as a side effect of the import poll job.
export * from "./held.js";
export * from "./plan.js";
export * from "./bulk.js";
export * from "./place.js";

/** Derived from config: dry-run is the default, and apply is an explicit act. */
import { CONFIG } from "../config/index.js";
import { loggerFor } from "../logs/root.js";

export const DEFAULT_IMPORT_MODE: ImportMode = CONFIG.import.mode.default;

function codesOf(refusals: readonly { code: ImportRefusal }[]): ImportRefusal[] {
  return [...new Set(refusals.map((refusal) => refusal.code))];
}

export async function importFiles(
  request: ImportRequest,
  operations: PlaceOperations = {},
): Promise<ImportResult> {
  const log = operations.logger ?? loggerFor("import");
  const planned = await planImport(request);
  if ((request.mode ?? DEFAULT_IMPORT_MODE) === "dry-run") {
    const refused = [...planned.refusals];
    log.info("files placed", { placed: 0, dryRun: true });
    if (refused.length > 0) {
      log.warn("files refused", { refused: refused.length, codes: codesOf(refused) });
    }
    return { planned, placed: [], refused, dryRun: true };
  }
  const { placed, refused } = await placeImport(planned, operations);
  const allRefused = [...planned.refusals, ...refused];
  const adopted = placed.filter((placement) => placement.adopted === true).length;
  log.info("files placed", { placed: placed.length, adopted, dryRun: false });
  // One line for the batch: the per-file facts are in the result and the
  // per-file diagnostics place() already emitted.
  if (allRefused.length > 0) {
    log.warn("files refused", { refused: allRefused.length, codes: codesOf(allRefused) });
  }
  return { planned, placed, refused: allRefused, dryRun: false };
}
