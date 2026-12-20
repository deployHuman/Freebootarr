import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import {
  DEFAULT_IMPORT_MODE,
  IMPORT_SOURCE,
  SqlImportStore,
  loggerFor,
  messageOf,
  placeImport,
  recordImport,
  requireApprovedImportDecision,
} from "@freebootarr/core";
import { planRequest, type ImportRunInput, type PlannedRequest } from "./planning.js";
import {
  ImportPlanChangedError,
  importPlanToken,
  type ImportRecordingView,
  type ImportRunResult,
} from "./result.js";

/**
 * Plan, place when the mode says so, record the placement and commit it.
 *
 * The caller may keep the plan: `planned` is returned in both modes, and the
 * order is fixed so a caller that persists between the phases can still use
 * `planImport`/`placeImport` directly with the same result shapes.
 */
export async function runImport(input: ImportRunInput): Promise<ImportRunResult> {
  const apply = (input.request.mode ?? DEFAULT_IMPORT_MODE) === "apply";
  const decisionId = input.decisionId;
  const placeOnly = input.placeOnly === true && input.source !== IMPORT_SOURCE.grab &&
    (input.grabId === undefined || input.grabId === null);
  if (apply && decisionId !== undefined) requireApprovedImportDecision(decisionId);
  const planning: PlannedRequest =
    apply && decisionId === undefined && !placeOnly
      ? {
          plan: {
            steps: [],
            refusals: [],
            roots: {
              downloadRoot: input.request.downloadRoot,
              libraryRoot: input.request.libraryRoot,
            },
          },
          unpackedRoot: null,
        }
      : await planRequest(input);
  const planned = planning.plan;

  if (!apply) {
    return {
      planned,
      placed: [],
      refused: [...planned.refusals],
      dryRun: true,
      recording: {
        status: "skipped",
        reason: "a dry run places nothing, so there is nothing to record",
      },
      importId: null,
      importState: null,
      failure: null,
    };
  }

  try {
    if (input.planToken !== undefined && input.planToken !== importPlanToken(planned, decisionId)) {
      throw new ImportPlanChangedError();
    }

    const recorded = await recordImport({
      store: input.store ?? new SqlImportStore(),
      importId: randomUUID(),
      ...(input.grabId === undefined ? {} : { grabId: input.grabId }),
      ...(input.source === undefined ? {} : { source: input.source }),
      ...(decisionId === undefined ? {} : { decisionId }),
      placeOnly,
      // For an authorised request this is the resolved root the planner checked.
      targetRoot: planned.roots.libraryRoot,
      plan: planned,
      place: () => placeImport(planned, input.place ?? {}),
      ...(input.record === undefined ? {} : { record: input.record }),
    });

    const recording: ImportRecordingView =
      recorded.recording.reason === null
        ? { status: recorded.recording.status, entries: recorded.recording.entries }
        : {
            status: recorded.recording.status,
            reason: recorded.recording.reason,
            entries: recorded.recording.entries,
          };

    return {
      planned,
      placed: recorded.placed,
      refused: recorded.refused,
      dryRun: false,
      recording,
      importId: recorded.record.id,
      importState: recorded.record.state,
      failure: recorded.failure,
    };
  } finally {
    // The temporary extraction is this attempt's own scratch space. Placed
    // files are links, copies or renames that no longer need it, and leaving it
    // behind would grow the download root on every packed import.
    if (planning.unpackedRoot !== null) {
      try {
        await fs.rm(planning.unpackedRoot, { recursive: true, force: true });
      } catch (error) {
        // A leftover scratch folder grows the download root on every attempt,
        // so a failure here is worth a line even though the import is done.
        loggerFor("import.unpack").warn("unpack scratch folder could not be removed", {
          root: planning.unpackedRoot,
          reason: messageOf(error),
        });
      }
    }
  }
}
