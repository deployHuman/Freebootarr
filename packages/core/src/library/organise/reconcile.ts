import { lstatOrNullQuiet } from "../../fs/lstat.js";
import {
  finishMove,
  LIBRARY_MOVE_OUTCOME,
  selectPlannedMoves,
} from "../../persist/library-moves.js";

/**
 * Reconcile `planned` rows after a crash.
 *
 * A row is `planned` before the bytes move. If the destination exists and the
 * source does not, the move happened; if the source is still there, it did not.
 * Both or neither is ambiguous and is recorded as failed; no file is touched.
 */
export async function reconcilePlannedMoves(): Promise<{ moved: number; failed: number }> {
  let moved = 0;
  let failed = 0;
  for (const row of selectPlannedMoves()) {
    const [fromStat, toStat] = await Promise.all([
      lstatOrNullQuiet(row.from_path),
      lstatOrNullQuiet(row.to_path),
    ]);
    if (toStat !== null && fromStat === null) {
      finishMove({
        id: row.id,
        outcome:
          row.direction === "undo"
            ? LIBRARY_MOVE_OUTCOME.undone
            : row.kind === "hold"
              ? LIBRARY_MOVE_OUTCOME.held
              : LIBRARY_MOVE_OUTCOME.moved,
        mechanism: null,
        reason: "reconciled after a crash: the destination exists and the source does not",
      });
      moved += 1;
      continue;
    }
    finishMove({
      id: row.id,
      outcome: LIBRARY_MOVE_OUTCOME.failed,
      mechanism: null,
      reason:
        fromStat !== null && toStat !== null
          ? "interrupted: both the source and the destination exist"
          : fromStat !== null
            ? "interrupted: the source still exists; the move did not happen"
            : "interrupted: neither the source nor the destination exists",
    });
    failed += 1;
  }
  return { moved, failed };
}
