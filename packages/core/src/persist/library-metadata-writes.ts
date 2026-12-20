/**
 * The metadata-write journal's statements.
 *
 * A row is inserted `planned` after the backup exists and before the atomic
 * write, then finished once the write succeeds or fails. Undo walks the written
 * rows of one run and marks each one `undone`, so a second undo cannot repeat.
 */

import { db } from "../db.js";

export interface MetadataWriteRow {
  id: number;
  run_id: string;
  catalog_key: string;
  media_type: string;
  kind: string;
  target_path: string;
  backup_path: string | null;
  sha256: string;
  bytes: number;
  outcome: string;
  reason: string | null;
  at: string;
}

const COLUMNS =
  "id, run_id, catalog_key, media_type, kind, target_path, backup_path, sha256, bytes, " +
  "outcome, reason, at";

export interface MetadataWriteInsert {
  readonly runId: string;
  readonly catalogKey: string;
  readonly mediaType: string;
  readonly kind:
    | "nfo"
    | "json"
    | "poster"
    | "backdrop"
    | "cover"
    | "logo"
    | "banner"
    | "landscape"
    | "clearart"
    | "discart"
    | "season-poster"
    | "actor";
  readonly targetPath: string;
  readonly backupPath: string | null;
  readonly sha256: string;
  readonly bytes: number;
  readonly at: string;
}

export function insertMetadataWrite(row: MetadataWriteInsert): MetadataWriteRow {
  const result = db()
    .prepare(
      `INSERT INTO library_metadata_writes
         (run_id, catalog_key, media_type, kind, target_path, backup_path, sha256, bytes,
          outcome, at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'planned', epoch_ms(?))`,
    )
    .run(
      row.runId,
      row.catalogKey,
      row.mediaType,
      row.kind,
      row.targetPath,
      row.backupPath,
      row.sha256,
      row.bytes,
      row.at,
    );
  const written = selectMetadataWrite(Number(result.lastInsertRowid));
  if (written === null) throw new Error("a metadata-write row is missing after its insert");
  return written;
}

export function finishMetadataWrite(input: {
  readonly id: number;
  readonly outcome: "written" | "failed";
  readonly reason: string | null;
}): MetadataWriteRow {
  db()
    .prepare(
      `UPDATE library_metadata_writes
          SET outcome = ?, reason = ?
        WHERE id = ? AND outcome = 'planned'`,
    )
    .run(input.outcome, input.reason, input.id);
  const row = selectMetadataWrite(input.id);
  if (row === null) throw new Error(`metadata write ${input.id} disappeared while finishing`);
  return row;
}

export function markMetadataWriteUndone(input: {
  readonly id: number;
  readonly at: string;
}): MetadataWriteRow {
  db()
    .prepare(
      `UPDATE library_metadata_writes
          SET outcome = 'undone', reason = NULL, at_ms = epoch_ms(?)
        WHERE id = ? AND outcome = 'written'`,
    )
    .run(input.at, input.id);
  const row = selectMetadataWrite(input.id);
  if (row === null) throw new Error(`metadata write ${input.id} disappeared during undo`);
  return row;
}

export function selectMetadataWrite(id: number): MetadataWriteRow | null {
  const row = db()
    .prepare(`SELECT ${COLUMNS} FROM library_metadata_writes WHERE id = ?`)
    .get(id) as unknown as MetadataWriteRow | undefined;
  return row ?? null;
}

export function selectMetadataWritesForRun(runId: string): MetadataWriteRow[] {
  return db()
    .prepare(`SELECT ${COLUMNS} FROM library_metadata_writes WHERE run_id = ? ORDER BY id`)
    .all(runId) as unknown as MetadataWriteRow[];
}

export function selectMetadataWritesForCatalog(catalogKey: string): MetadataWriteRow[] {
  return db()
    .prepare(
      `SELECT ${COLUMNS} FROM library_metadata_writes
        WHERE catalog_key = ? ORDER BY id DESC`,
    )
    .all(catalogKey) as unknown as MetadataWriteRow[];
}
