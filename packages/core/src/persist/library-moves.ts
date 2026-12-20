/**
 * The move journal's statements.
 *
 * A row is inserted `planned` before the filesystem changes and updated once the
 * outcome is known. The organiser and undo share the table; `direction` and
 * `reverses_id` keep a reversal distinguishable from the move it reverses.
 */

import { db } from "../db.js";

export type LibraryMoveOutcome = "moved" | "held" | "refused" | "failed" | "undone";
export const LIBRARY_MOVE_OUTCOME = {
  moved: "moved",
  held: "held",
  refused: "refused",
  failed: "failed",
  undone: "undone",
} as const satisfies Readonly<Record<LibraryMoveOutcome, LibraryMoveOutcome>>;

export interface MoveRow {
  id: number;
  run_id: string;
  scan_id: string | null;
  item_id: number | null;
  kind: string;
  direction: string;
  reverses_id: number | null;
  from_path: string;
  to_path: string;
  dev: number;
  ino: number;
  size_bytes: number;
  mtime_ms: number;
  mechanism: string | null;
  origin_before: string | null;
  outcome: string;
  reason: string | null;
  at: string;
}

const COLUMNS =
  "id, run_id, scan_id, item_id, kind, direction, reverses_id, from_path, to_path, dev, ino, " +
  "size_bytes, mtime_ms, mechanism, origin_before, outcome, reason, at";

export interface MoveInsert {
  readonly runId: string;
  readonly scanId: string | null;
  readonly itemId: number | null;
  readonly kind: "hold" | "move";
  readonly direction: "organise" | "undo";
  readonly reversesId: number | null;
  readonly fromPath: string;
  readonly toPath: string;
  readonly dev: number;
  readonly ino: number;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
  readonly originBefore: "import" | "adopted" | "organised" | null;
  readonly at: string;
}

export function insertMove(row: MoveInsert): MoveRow {
  const result = db()
    .prepare(
      `INSERT INTO library_moves
         (run_id, scan_id, item_id, kind, direction, reverses_id, from_path, to_path,
          dev, ino, size_bytes, mtime_ns, origin_before, outcome, at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, mtime_ns(?), ?, 'planned', epoch_ms(?))`,
    )
    .run(
      row.runId,
      row.scanId,
      row.itemId,
      row.kind,
      row.direction,
      row.reversesId,
      row.fromPath,
      row.toPath,
      row.dev,
      row.ino,
      row.sizeBytes,
      row.mtimeMs,
      row.originBefore,
      row.at,
    );
  const written = selectMove(Number(result.lastInsertRowid));
  if (written === null) throw new Error("a library move row is missing after its insert");
  return written;
}

export function finishMove(input: {
  readonly id: number;
  readonly outcome: LibraryMoveOutcome;
  readonly mechanism: "link" | "copy" | null;
  readonly reason: string | null;
}): MoveRow {
  db()
    .prepare(
      `UPDATE library_moves
          SET outcome = ?, mechanism = ?, reason = ?
        WHERE id = ? AND outcome = 'planned'`,
    )
    .run(input.outcome, input.mechanism, input.reason, input.id);
  const row = selectMove(input.id);
  if (row === null) throw new Error(`library move ${input.id} disappeared while finishing`);
  return row;
}

export function selectMove(id: number): MoveRow | null {
  const row = db()
    .prepare(`SELECT ${COLUMNS} FROM library_moves WHERE id = ?`)
    .get(id) as unknown as MoveRow | undefined;
  return row ?? null;
}

export function selectPlannedMoves(): MoveRow[] {
  return db()
    .prepare(`SELECT ${COLUMNS} FROM library_moves WHERE outcome = 'planned' ORDER BY id`)
    .all() as unknown as MoveRow[];
}

export function selectMovesForRun(runId: string): MoveRow[] {
  return db()
    .prepare(`SELECT ${COLUMNS} FROM library_moves WHERE run_id = ? ORDER BY id`)
    .all(runId) as unknown as MoveRow[];
}

export function selectMovesForScan(scanId: string): MoveRow[] {
  return db()
    .prepare(`SELECT ${COLUMNS} FROM library_moves WHERE scan_id = ? ORDER BY id`)
    .all(scanId) as unknown as MoveRow[];
}

export function selectOrganiseMoves(runId: string): MoveRow[] {
  return db()
    .prepare(
      `SELECT ${COLUMNS} FROM library_moves
        WHERE run_id = ? AND direction = 'organise' ORDER BY id DESC`,
    )
    .all(runId) as unknown as MoveRow[];
}
