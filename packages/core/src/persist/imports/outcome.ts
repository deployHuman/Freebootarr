import { messageOf } from "../../errors.js";
import { checkConservation } from "../../import/conservation.js";
import type {
  ImportRefusalReport,
  ImportResult,
  PlacementResult,
} from "../../import/types.js";
import { getLibraryEntry } from "../../library/index.js";
import type { LibraryRecording } from "../../library/types.js";
import { PersistNotFoundError } from "../errors.js";
import { nonEmptyText } from "../fields.js";
import { appendImportEvent } from "./events.js";
import { finalPlacements, positiveInteger } from "./plan.js";
import {
  IMPORT_SOURCE,
  type ImportReasonCode,
  type ImportRecord,
  type ImportRecordingOutcome,
  type ImportSettlement,
  type ImportStore,
  type RecordImportInput,
  type RecordImportOutcome,
} from "./types.js";

async function failQuietly(
  store: ImportStore,
  importId: string,
  reason: string,
  code: ImportReasonCode,
): Promise<ImportRecord> {
  try {
    return await store.fail(importId, reason, { code });
  } catch {
    // The row is the evidence of what happened; if it cannot take the failure,
    // report what it still says rather than losing the original reason.
    const current = await store.getImport(importId);
    if (current !== null) return current;
    throw new PersistNotFoundError("import", importId);
  }
}

/**
 * Reads every recorded row back. A recorder that returns fewer entries than it
 * was handed, or an id that no longer reads, is a placement without evidence —
 * which is the failure this whole module exists to stop reporting as success.
 */
export function unrecordedPaths(
  decisionId: number,
  placements: readonly PlacementResult[],
  recordings: readonly LibraryRecording[],
): string[] {
  const idByPath = new Map(recordings.map((recording) => [recording.entry.path, recording.entry.id]));
  const missing: string[] = [];
  for (const placement of placements) {
    const id = idByPath.get(placement.path);
    const entry = id === undefined ? null : getLibraryEntry(id);
    if (entry === null || entry.decisionId !== decisionId || entry.path !== placement.path) {
      missing.push(placement.path);
    }
  }
  return missing;
}

const NOTHING_TO_RECORD: ImportRecordingOutcome = {
  status: "skipped",
  reason: "nothing was placed",
  entries: [],
};

export class ImportRecordingError extends Error {
  readonly code: "recording-failed" | "library-row-missing";

  constructor(code: "recording-failed" | "library-row-missing", reason: string) {
    super(reason);
    this.code = code;
  }
}

async function decisionMissing(
  store: ImportStore,
  id: string,
  placed: readonly PlacementResult[],
  refused: readonly ImportRefusalReport[],
): Promise<RecordImportOutcome> {
  const reason = "an approved decision is required to record a file in the library; none was supplied";
  return {
    record: await failQuietly(store, id, reason, "not-recorded"),
    placed,
    refused,
    recording: { status: "unavailable", reason, entries: [] },
    failure: { code: "not-recorded", reason },
  };
}

export function settledImport(
  result: ImportResult,
  { record, recordings }: ImportSettlement,
): RecordImportOutcome {
  const entries = (recordings ?? []).map(({ entry, created }) => ({
    id: entry.id,
    path: entry.path,
    created,
  }));
  return {
    record,
    placed: result.placed,
    refused: result.refused,
    recording: { status: "recorded", reason: null, entries },
    failure: null,
  };
}

/**
 * The one recording path: intent before bytes, placement, library rows,
 * verification, commit — or a recorded failure that says why.
 *
 * Both entry points call this, so a manual placement and a polled grab write
 * the same row with the same facts; `source` is the only difference the schema
 * carries. A dry run never reaches here: a description is not a placement, and
 * only an apply has an outcome to record.
 *
 * A placement with no library row is a failure, not a success. The row keeps
 * the placement (the bytes are on disk and the file rows say so) and moves to
 * `failed` with a code the caller can branch on, instead of a `committed` row
 * that claims evidence it does not have.
 */
async function recordImportOutcome(input: RecordImportInput): Promise<RecordImportOutcome> {
  const { store, plan } = input;
  const importId = nonEmptyText(input.importId, "import.id");
  const decisionId = input.decisionId === undefined || input.decisionId === null
    ? null
    : positiveInteger(input.decisionId, "import.decisionId");

  // The intent must exist before any byte moves: that row is how a crash is
  // recognised, and a caller that never wrote one could not be resumed.
  const intent = await store.recordIntent({
    id: importId,
    ...(input.grabId === undefined ? {} : { grabId: input.grabId }),
    ...(input.source === undefined ? {} : { source: input.source }),
    decisionId,
    targetRoot: nonEmptyText(input.targetRoot, "import.targetRoot"),
    plan,
  });

  if (
    decisionId === null &&
    !(intent.source === IMPORT_SOURCE.manual && input.placeOnly === true)
  ) {
    return await decisionMissing(store, importId, [], plan.refusals);
  }

  let placed: readonly PlacementResult[];
  let refused: readonly ImportRefusalReport[];
  let rawPlaced: readonly PlacementResult[];
  try {
    const outcome = await input.place();
    // A replacement's staging rename and its hold are steps, not library
    // files. Only the placement at the final target is a file row and a
    // library row; the rest stay evidence in the plan.
    rawPlaced = outcome.placed;
    placed = finalPlacements(plan, outcome.placed);
    refused = [...plan.refusals, ...outcome.refused];
  } catch (error) {
    const reason = `placement failed: ${messageOf(error)}`;
    const record = await failQuietly(store, importId, reason, "import-failed");
    return {
      record,
      placed: [],
      refused: [...plan.refusals],
      recording: NOTHING_TO_RECORD,
      failure: { code: "import-failed", reason },
    };
  }

  const result: ImportResult = {
    planned: plan,
    placed: [...placed],
    refused: [...refused],
    dryRun: false,
  };
  const record = await store.markPlaced(importId, result);

  if (placed.length === 0) {
    const codes = [...new Set(refused.map((refusal) => refusal.code))];
    const code = codes[0] ?? "nothing-placed";
    const reason =
      codes.length === 0
        ? "the plan had nothing to place"
        : `every file was refused: ${codes.join(", ")}`;
    return {
      record,
      placed,
      refused,
      recording: NOTHING_TO_RECORD,
      failure: { code, reason },
    };
  }

  // Conservation: once something landed, every planned name must hold a file of
  // the planned size or the refusal that explains why it does not. `place()`
  // verified each copy as it made it; this is the whole-set answer the commit is
  // allowed to trust, and it runs after `markPlaced` so a failed row still
  // carries what landed. A run that placed nothing is a refusal, not a
  // conservation question, so the branch above answers it first.
  const conservation = checkConservation({
    plan,
    placed: rawPlaced,
    refused: result.refused,
  });
  if (!conservation.conserved) {
    const reason = conservation.refusals.map((report) => report.message).join("; ");
    const failed = await failQuietly(store, importId, reason, "conservation-mismatch");
    return {
      record: failed,
      placed,
      refused: [...refused, ...conservation.refusals],
      recording: NOTHING_TO_RECORD,
      failure: { code: "conservation-mismatch", reason },
    };
  }

  if (decisionId === null) {
    return await decisionMissing(store, importId, placed, refused);
  }

  try {
    return settledImport(result, await store.settlePlaced(importId, input.record));
  } catch (error) {
    const code = error instanceof ImportRecordingError ? error.code : "import-failed";
    const reason = error instanceof ImportRecordingError
      ? error.message
      : `the import could not be committed: ${messageOf(error)}`;
    return {
      record: await failQuietly(store, importId, reason, code),
      placed,
      refused,
      recording: { status: "failed", reason, entries: [] },
      failure: { code, reason },
    };
  }
}

/**
 * The one recording path, plus the event projection.
 *
 * Keeping the projection outside the row's transaction is deliberate: the row
 * is the evidence, and an event that cannot be written must not roll back a
 * placement that already happened.
 */
export async function recordImport(input: RecordImportInput): Promise<RecordImportOutcome> {
  const outcome = await recordImportOutcome(input);
  appendImportEvent(outcome);
  return outcome;
}
