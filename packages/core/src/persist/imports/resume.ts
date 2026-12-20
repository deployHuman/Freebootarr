import { placementStillMatches } from "../../import/identity.js";
import type { ImportPlan, PlanStep } from "../../import/types.js";
import { getLibraryEntryByPath } from "../../library/index.js";
import { appendImportEvent } from "./events.js";
import { settledImport } from "./outcome.js";
import {
  IMPORT_FILE_STATE,
  IMPORT_STATE,
  type ImportFileRecord,
  type ImportStore,
  type ResumePlacedImportResult,
} from "./types.js";

function sourceStepOf(plan: ImportPlan, file: ImportFileRecord): PlanStep | undefined {
  const placement = plan.steps.find((step) => step.to === file.targetPath);
  if (placement?.kind !== "finalize" || placement.from === file.sourcePath) return placement;
  return plan.steps.find((step) => step.to === placement.from && step.from === file.sourcePath);
}

/**
 * A crash after markPlaced can leave the file and its durable result but no
 * library row. Verify every file against the plan's original identity, then
 * settle only the database. A legacy plan with no identity or an unexpected
 * destination needs an operator, not replay of an old plan.
 */
export async function resumePlacedImport(store: ImportStore, id: string): Promise<ResumePlacedImportResult> {
  const current = await store.getImport(id);
  if (current === null || current.state !== IMPORT_STATE.placed) return { status: "skipped" };
  const result = current.result;
  if (current.decisionId === null || result === null || result.placed.length === 0) {
    return { status: "unverified", reason: "the placed import has no recorded result or approving decision" };
  }
  const files = (await store.getFiles(id)).filter(
    (file) => file.state === IMPORT_FILE_STATE.placed,
  );
  const byTarget = new Map(files.map((file) => [file.targetPath, file]));
  if (files.length !== result.placed.length) {
    return { status: "unverified", reason: "the import's recorded placement and file rows disagree" };
  }
  for (const placement of result.placed) {
    const file = byTarget.get(placement.path);
    const expected = file === undefined ? undefined : sourceStepOf(current.plan, file)?.expectedSource;
    if (file === undefined || expected === undefined ||
      file.sizeBytes !== placement.bytes || file.placedAs !== placement.how ||
      !(await placementStillMatches(current.plan.roots, file.sourcePath, placement, expected))) {
      return { status: "unverified", reason: `the recorded placement at "${placement.path}" could not be verified` };
    }
  }
  for (const placement of result.placed) {
    const entry = getLibraryEntryByPath(placement.path);
    if (entry !== null && entry.decisionId !== current.decisionId &&
      Date.parse(entry.recordedAt) >= current.createdAt) {
      return { status: "unverified", reason: `a newer library entry already owns "${placement.path}"` };
    }
  }

  const settled = await store.settlePlaced(id);
  if (settled.recordings === null) return { status: "skipped" };
  appendImportEvent(settledImport(result, settled));
  return { status: "committed", record: settled.record };
}
