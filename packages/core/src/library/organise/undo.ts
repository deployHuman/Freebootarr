import path from "node:path";

import { UNDO_OUTCOME } from "../../domain.js";
import { messageOf } from "../../errors.js";
import { appendEvent } from "../../events/stream.js";
import { EVENT_TYPE } from "../../events/types.js";
import { isWithinRoot } from "../../import/guard.js";
import { realPathOfNearest } from "../../import/plan.js";
import { lstatOrNullQuiet } from "../../fs/lstat.js";
import {
  moveLibraryRowPath,
  selectLibraryRowByPath,
} from "../../persist/library.js";
import {
  finishMove,
  insertMove,
  LIBRARY_MOVE_OUTCOME,
  selectMove,
  selectMovesForRun,
  selectOrganiseMoves,
  type MoveRow,
} from "../../persist/library-moves.js";
import { getLibraryScan } from "../scan.js";
import { moveIdentityMatches, moveNoReplace } from "./fs.js";
import { reconcilePlannedMoves } from "./reconcile.js";
import { atOf, identityOf, originBeforeOf, originOfRow, refusal } from "./shared.js";
import {
  MoveError,
  OrganiseRequestError,
  type OrganiseOptions,
  type OrganiseRefusal,
  type UndoPlan,
  type UndoStep,
} from "./types.js";

function rootForMove(row: MoveRow): string | null {
  if (row.scan_id === null) return null;
  const scan = getLibraryScan(row.scan_id);
  if (scan === null) return null;
  let best: string | null = null;
  for (const root of scan.roots) {
    if (root.realPath === null) continue;
    if (!isWithinRoot(root.realPath, row.from_path)) continue;
    if (best === null || root.realPath.length > best.length) best = root.realPath;
  }
  return best;
}

export async function undoOrganiseRun(
  runId: string,
  options: OrganiseOptions & { readonly dryRun?: boolean } = {},
): Promise<UndoPlan> {
  if (typeof runId !== "string" || runId.length === 0) {
    throw new OrganiseRequestError("runId is required");
  }
  const moves = selectOrganiseMoves(runId);
  if (moves.length === 0) throw new OrganiseRequestError(`no organise run ${runId}`);
  const dryRun = options.dryRun !== false;
  const at = atOf(options);
  if (!dryRun) await reconcilePlannedMoves();

  const steps: UndoStep[] = [];
  const refusals: OrganiseRefusal[] = [];
  // An apply runs the steps in this order, so a held conflict's destination is
  // freed by the step before it. A preview reading only the filesystem on disk
  // reported those restores as `target-exists` while the apply carried them
  // out; the map makes the dry run walk the same sequence.
  const virtualExists = new Map<string, boolean>();
  const existsAtStep = async (file: string): Promise<boolean> => {
    if (!dryRun) return (await lstatOrNullQuiet(file)) !== null;
    const known = virtualExists.get(file);
    if (known !== undefined) return known;
    return (await lstatOrNullQuiet(file)) !== null;
  };

  for (const row of moves) {
    if (
      row.outcome !== LIBRARY_MOVE_OUTCOME.moved &&
      row.outcome !== LIBRARY_MOVE_OUTCOME.held
    ) {
      continue;
    }
    const from = row.to_path;
    const to = row.from_path;
    const fromStat = await lstatOrNullQuiet(from);
    if (!(await existsAtStep(from))) {
      refusals.push(
        refusal(row.item_id, from, "missing", "the moved file is no longer at its destination"),
      );
      continue;
    }
    if (await existsAtStep(to)) {
      refusals.push(
        refusal(row.item_id, to, "target-exists", `"${to}" is occupied; nothing is overwritten`),
      );
      continue;
    }
    // A dry-run `from` created by an earlier simulated step has no real stat to
    // compare; the journal row is the only identity available there.
    const identityOk = fromStat === null ? dryRun : moveIdentityMatches(fromStat, row);
    if (!identityOk) {
      refusals.push(
        refusal(
          row.item_id,
          from,
          "changed-since-move",
          "the file at the destination is not the one this move recorded",
        ),
      );
      continue;
    }
    const root = rootForMove(row);
    if (root === null) {
      refusals.push(
        refusal(row.item_id, from, "outside-root", "the move has no scan root to prove containment"),
      );
      continue;
    }
    const parent = await realPathOfNearest(path.dirname(to));
    if (!isWithinRoot(root, parent)) {
      refusals.push(
        refusal(row.item_id, to, "outside-root", `"${path.dirname(to)}" resolves outside ${root}`),
      );
      continue;
    }

    const step: UndoStep = {
      moveId: row.id,
      from,
      to,
      reason: row.kind === "hold" ? "restore the held target" : "reverse the organised move",
      outcome: UNDO_OUTCOME.planned,
    };
    if (dryRun) {
      virtualExists.set(from, false);
      virtualExists.set(to, true);
      steps.push(step);
      continue;
    }
    if (fromStat === null) {
      // A dry run returns above; an apply reached here through the same lstat.
      refusals.push(
        refusal(row.item_id, from, "missing", "the moved file is no longer at its destination"),
      );
      continue;
    }

    const originBefore = originOfRow(selectLibraryRowByPath(from)?.origin);
    const undoRow = insertMove({
      runId,
      scanId: row.scan_id,
      itemId: row.item_id,
      kind: row.kind === "hold" ? "hold" : "move",
      direction: "undo",
      reversesId: row.id,
      fromPath: from,
      toPath: to,
      ...identityOf(fromStat),
      originBefore,
      at,
    });
    try {
      const mechanism = await moveNoReplace(from, to);
      finishMove({ id: undoRow.id, outcome: UNDO_OUTCOME.undone, mechanism, reason: null });
      step.outcome = UNDO_OUTCOME.undone;
      moveLibraryRowPath({
        from,
        to,
        sizeBytes: fromStat.size,
        placedHow: "move",
        origin: originBeforeOf(row),
        updatedAt: at,
      });
      appendEvent({
        type: EVENT_TYPE.libraryUndone,
        actor: "core:library",
        at,
        mediaType: null,
        subjectKind: null,
        subjectId: null,
        payload: { runId, reversedMoveId: row.id, from, to },
      });
    } catch (error) {
      const code = error instanceof MoveError ? error.code : "move-failed";
      finishMove({
        id: undoRow.id,
        outcome: UNDO_OUTCOME.failed,
        mechanism: null,
        reason: messageOf(error),
      });
      step.outcome = UNDO_OUTCOME.failed;
      refusals.push(
        refusal(row.item_id, from, code, messageOf(error)),
      );
    }
    steps.push(step);
  }

  return {
    runId,
    dryRun,
    steps,
    refusals,
    counts: {
      undone: steps.filter((step) => step.outcome === UNDO_OUTCOME.undone).length,
      refused: refusals.length,
    },
  };
}

/** The journal, for a route or a test that needs to see what happened. */
export function organiseRunMoves(runId: string): readonly MoveRow[] {
  return selectMovesForRun(runId);
}

/** The move a single row names; exported for reconciliation tests. */
export function organiseMove(id: number): MoveRow | null {
  return selectMove(id);
}
