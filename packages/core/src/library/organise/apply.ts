import { messageOf } from "../../errors.js";
import { appendEvent } from "../../events/stream.js";
import { EVENT_TYPE } from "../../events/types.js";
import { lstatOrNullQuiet } from "../../fs/lstat.js";
import {
  moveLibraryRowPath,
  selectLibraryRowByPath,
} from "../../persist/library.js";
import {
  finishMove,
  insertMove,
  LIBRARY_MOVE_OUTCOME,
  type MoveRow,
} from "../../persist/library-moves.js";
import { identityMatches } from "../file-identity.js";
import { moveNoReplace } from "./fs.js";
import type { PlannedItem } from "./plan.js";
import { identityOf, originBeforeOf, originOfRow, refusal } from "./shared.js";
import { MoveError, ORGANISE_STEP_OUTCOME } from "./types.js";
import type { OrganiseRefusal, OrganiseStep } from "./types.js";

export async function applyPlannedItem(
  runId: string,
  planned: PlannedItem,
  steps: OrganiseStep[],
  at: string,
  log: (message: string, context?: Record<string, unknown>) => void,
): Promise<{ readonly refusals: OrganiseRefusal[] }> {
  const refusals: OrganiseRefusal[] = [];
  if (planned.skip !== null) {
    const move = steps.find((step) => step.kind === "skip");
    if (move !== undefined) move.outcome = ORGANISE_STEP_OUTCOME.skipped;
    return { refusals };
  }

  const current = await lstatOrNullQuiet(planned.item.path);
  if (current === null || !identityMatches(current, planned.item.identity)) {
    refusals.push(
      refusal(
        planned.item.id,
        planned.item.path,
        "changed-since-scan",
        "the file changed while the plan was waiting; nothing was moved",
      ),
    );
    for (const step of steps) step.outcome = ORGANISE_STEP_OUTCOME.failed;
    return { refusals };
  }

  let holdRow: MoveRow | null = null;
  const holdStep = steps.find((step) => step.kind === "hold");
  if (holdStep !== undefined) {
    const targetStat = await lstatOrNullQuiet(planned.target);
    if (targetStat === null) {
      holdStep.outcome = ORGANISE_STEP_OUTCOME.skipped;
      holdStep.reason = "the conflicting target disappeared; the move can proceed";
    } else {
      const originBefore = originOfRow(selectLibraryRowByPath(planned.target)?.origin);
      holdRow = insertMove({
        runId,
        scanId: planned.item.scanId,
        itemId: planned.item.id,
        kind: "hold",
        direction: "organise",
        reversesId: null,
        fromPath: planned.target,
        toPath: planned.hold ?? holdStep.to,
        ...identityOf(targetStat),
        originBefore,
        at,
      });
      try {
        const mechanism = await moveNoReplace(planned.target, holdStep.to);
        finishMove({ id: holdRow.id, outcome: LIBRARY_MOVE_OUTCOME.held, mechanism, reason: null });
        holdStep.outcome = ORGANISE_STEP_OUTCOME.held;
        holdStep.mechanism = mechanism;
        moveLibraryRowPath({
          from: planned.target,
          to: holdStep.to,
          sizeBytes: targetStat.size,
          placedHow: "move",
          origin: null,
          updatedAt: at,
        });
        appendEvent({
          type: EVENT_TYPE.libraryHeld,
          actor: "core:library",
          at,
          mediaType: planned.item.mediaType,
          subjectKind: planned.item.subject?.kind ?? null,
          subjectId: planned.item.subject?.id ?? null,
          payload: { runId, itemId: planned.item.id, from: planned.target, to: holdStep.to },
        });
      } catch (error) {
        const code = error instanceof MoveError ? error.code : "hold-failed";
        finishMove({
          id: holdRow.id,
          outcome: LIBRARY_MOVE_OUTCOME.failed,
          mechanism: null,
          reason: messageOf(error),
        });
        holdStep.outcome = ORGANISE_STEP_OUTCOME.failed;
        refusals.push(refusal(planned.item.id, planned.target, code, holdStep.reason));
        const moveStep = steps.find((step) => step.kind === "move");
        if (moveStep !== undefined) moveStep.outcome = ORGANISE_STEP_OUTCOME.failed;
        return { refusals };
      }
    }
  }

  const moveStep = steps.find((step) => step.kind === "move");
  if (moveStep === undefined) return { refusals };
  const originBefore = originOfRow(selectLibraryRowByPath(planned.item.path)?.origin);
  const moveRow = insertMove({
    runId,
    scanId: planned.item.scanId,
    itemId: planned.item.id,
    kind: "move",
    direction: "organise",
    reversesId: null,
    fromPath: planned.item.path,
    toPath: planned.target,
    ...identityOf(planned.stat),
    originBefore,
    at,
  });
  try {
    const mechanism = await moveNoReplace(planned.item.path, planned.target);
    finishMove({ id: moveRow.id, outcome: LIBRARY_MOVE_OUTCOME.moved, mechanism, reason: null });
    moveStep.outcome = ORGANISE_STEP_OUTCOME.moved;
    moveStep.mechanism = mechanism;
    moveLibraryRowPath({
      from: planned.item.path,
      to: planned.target,
      sizeBytes: planned.stat.size,
      placedHow: "move",
      origin: "organised",
      updatedAt: at,
    });
    appendEvent({
      type: EVENT_TYPE.libraryOrganised,
      actor: "core:library",
      at,
      mediaType: planned.item.mediaType,
      subjectKind: planned.item.subject?.kind ?? null,
      subjectId: planned.item.subject?.id ?? null,
      payload: { runId, itemId: planned.item.id, from: planned.item.path, to: planned.target },
    });
  } catch (error) {
    const code = error instanceof MoveError ? error.code : "move-failed";
    finishMove({
      id: moveRow.id,
      outcome: LIBRARY_MOVE_OUTCOME.failed,
      mechanism: null,
      reason: messageOf(error),
    });
    moveStep.outcome = ORGANISE_STEP_OUTCOME.failed;
    refusals.push(refusal(planned.item.id, planned.item.path, code, messageOf(error)));
    log("organise move failed", { runId, itemId: planned.item.id, code });

    if (
      holdRow !== null &&
      holdStep !== undefined &&
      holdStep.outcome === ORGANISE_STEP_OUTCOME.held
    ) {
      const holdStat = await lstatOrNullQuiet(holdStep.to);
      const rollback = insertMove({
        runId,
        scanId: planned.item.scanId,
        itemId: planned.item.id,
        kind: "hold",
        direction: "undo",
        reversesId: holdRow.id,
        fromPath: holdStep.to,
        toPath: planned.target,
        ...identityOf(holdStat ?? planned.stat),
        originBefore: originBeforeOf(holdRow),
        at,
      });
      try {
        const mechanism = await moveNoReplace(holdStep.to, planned.target);
        finishMove({
          id: rollback.id,
          outcome: LIBRARY_MOVE_OUTCOME.undone,
          mechanism,
          reason: null,
        });
        holdStep.outcome = ORGANISE_STEP_OUTCOME.skipped;
        holdStep.reason = "rolled back because the file could not be moved";
      } catch (rollbackError) {
        finishMove({
          id: rollback.id,
          outcome: LIBRARY_MOVE_OUTCOME.failed,
          mechanism: null,
          reason: messageOf(rollbackError),
        });
      }
    }
  }
  return { refusals };
}
