/**
 * The recovery action log: what a restore or prune actually did.
 *
 * A dry run writes nothing here. Apply attempts write one row per item, including
 * refusals, so an operator can see why a copy was kept as well as what left.
 */
import { db } from "../db.js";

export type RecoveryActionType = "restore" | "prune";
export type RecoveryActionOutcome = "restored" | "pruned" | "refused" | "failed";

export interface RecoveryActionRow {
  id: number;
  at: string;
  actor: string;
  action: RecoveryActionType;
  kind: string;
  item_id: string;
  from_path: string | null;
  to_path: string | null;
  outcome: RecoveryActionOutcome;
  detail: string | null;
}

export interface RecoveryActionInsert {
  readonly at: string;
  readonly actor: string;
  readonly action: RecoveryActionType;
  readonly kind: string;
  readonly itemId: string;
  readonly fromPath: string | null;
  readonly toPath: string | null;
  readonly outcome: RecoveryActionOutcome;
  readonly detail: string | null;
}

const COLUMNS =
  "id, at, actor, action, kind, item_id, from_path, to_path, outcome, detail";

export function insertRecoveryAction(row: RecoveryActionInsert): RecoveryActionRow {
  const result = db()
    .prepare(
      `INSERT INTO recovery_actions
         (at_ms, actor, action, kind, item_id, from_path, to_path, outcome, detail)
       VALUES (epoch_ms(?), ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.at,
      row.actor,
      row.action,
      row.kind,
      row.itemId,
      row.fromPath,
      row.toPath,
      row.outcome,
      row.detail,
    );
  const id = Number(result.lastInsertRowid);
  const stored = db()
    .prepare(`SELECT ${COLUMNS} FROM recovery_actions WHERE id = ?`)
    .get(id) as unknown as RecoveryActionRow | undefined;
  if (stored === undefined) throw new Error("a recovery action is missing after its insert");
  return stored;
}

export function listRecoveryActions(limit = 100): RecoveryActionRow[] {
  const safe = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 100;
  return db()
    .prepare(`SELECT ${COLUMNS} FROM recovery_actions ORDER BY at_ms DESC, id DESC LIMIT ?`)
    .all(safe) as unknown as RecoveryActionRow[];
}
