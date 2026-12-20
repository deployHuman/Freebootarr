/**
 * The tag-repair journal's statements.
 *
 * A row is inserted `planned` with the exact field changes before the first
 * byte is rewritten, and finished once the write is known to have succeeded.
 * `backup_path` is the copy taken before the write, so the journal is enough to
 * find both the claim and the bytes it would take to reverse it.
 */

import { db } from "../db.js";

export interface TagWriteRow {
  id: number;
  run_id: string;
  scan_id: string | null;
  item_id: number | null;
  catalog_key: string | null;
  path: string;
  backup_path: string | null;
  changes_json: string;
  outcome: string;
  reason: string | null;
  at: string;
}

const COLUMNS =
  "id, run_id, scan_id, item_id, catalog_key, path, backup_path, changes_json, outcome, reason, at";

export interface TagWriteInsert {
  readonly runId: string;
  /** Absent for an enrichment write that has no scan item. */
  readonly scanId?: string | null;
  readonly itemId?: number | null;
  /** The catalog title an enrichment write belongs to; absent for scan repairs. */
  readonly catalogKey?: string | null;
  readonly path: string;
  readonly backupPath: string | null;
  readonly changesJson: string;
  readonly at: string;
}

export function insertTagWrite(row: TagWriteInsert): TagWriteRow {
  const result = db()
    .prepare(
      `INSERT INTO library_tag_writes
         (run_id, scan_id, item_id, catalog_key, path, backup_path, changes_json, outcome, at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'planned', epoch_ms(?))`,
    )
    .run(
      row.runId,
      row.scanId ?? null,
      row.itemId ?? null,
      row.catalogKey ?? null,
      row.path,
      row.backupPath,
      row.changesJson,
      row.at,
    );
  const written = selectTagWrite(Number(result.lastInsertRowid));
  if (written === null) throw new Error("a tag-write row is missing after its insert");
  return written;
}

export function finishTagWrite(input: {
  readonly id: number;
  readonly outcome: "written" | "refused" | "failed";
  readonly reason: string | null;
}): TagWriteRow {
  db()
    .prepare(
      `UPDATE library_tag_writes
          SET outcome = ?, reason = ?
        WHERE id = ? AND outcome = 'planned'`,
    )
    .run(input.outcome, input.reason, input.id);
  const row = selectTagWrite(input.id);
  if (row === null) throw new Error(`tag write ${input.id} disappeared while finishing`);
  return row;
}

export function selectTagWrite(id: number): TagWriteRow | null {
  const row = db()
    .prepare(`SELECT ${COLUMNS} FROM library_tag_writes WHERE id = ?`)
    .get(id) as unknown as TagWriteRow | undefined;
  return row ?? null;
}

export function selectTagWritesForRun(runId: string): TagWriteRow[] {
  return db()
    .prepare(`SELECT ${COLUMNS} FROM library_tag_writes WHERE run_id = ? ORDER BY id`)
    .all(runId) as unknown as TagWriteRow[];
}

export function selectTagWritesForCatalog(catalogKey: string): TagWriteRow[] {
  return db()
    .prepare(
      `SELECT ${COLUMNS} FROM library_tag_writes
        WHERE catalog_key = ? ORDER BY id DESC`,
    )
    .all(catalogKey) as unknown as TagWriteRow[];
}

export function selectTagWritesForScan(scanId: string, limit: number, offset: number): TagWriteRow[] {
  return db()
    .prepare(
      `SELECT ${COLUMNS} FROM library_tag_writes
        WHERE scan_id = ? ORDER BY id DESC LIMIT ? OFFSET ?`,
    )
    .all(scanId, limit, offset) as unknown as TagWriteRow[];
}

/**
 * Every written repair whose backup is named, newest first. The recovery
 * service checks whether each backup still exists on disk; the journal row is
 * kept after pruning so the change remains explainable.
 */
export function selectRecoverableTagWrites(): TagWriteRow[] {
  return db()
    .prepare(
      `SELECT ${COLUMNS} FROM library_tag_writes
        WHERE outcome = 'written' AND backup_path IS NOT NULL
        ORDER BY at_ms DESC, id DESC`,
    )
    .all() as unknown as TagWriteRow[];
}
