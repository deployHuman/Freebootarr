/**
 * The subtitle lookup journal: one row per target a run considered, plus the
 * run itself.
 *
 * Written rows carry the backup path and hash the undo path needs; refused and
 * failed rows carry their stable code so a retry can explain itself. The store
 * is storage only and never decides which candidate wins or whether a file may
 * be written.
 */

import { db, txWith } from "../db.js";

export interface SubtitleRunRow {
  id: string;
  actor: string;
  dry_run: number;
  started_at: string;
  finished_at: string | null;
  summary_json: string;
}

export interface SubtitleWriteRow {
  id: number;
  run_id: string;
  catalog_key: string;
  media_type: string;
  media_path: string;
  language: string;
  flags: string;
  provider: string | null;
  provider_file_id: string | null;
  target_path: string;
  backup_path: string | null;
  sha256: string | null;
  bytes: number | null;
  outcome: "planned" | "written" | "refused" | "failed" | "undone";
  code: string | null;
  reason: string | null;
  at: string;
}

const WRITE_COLUMNS =
  "id, run_id, catalog_key, media_type, media_path, language, flags, provider, " +
  "provider_file_id, target_path, backup_path, sha256, bytes, outcome, code, reason, at";

export function insertSubtitleRun(input: {
  readonly id: string;
  readonly actor: string;
  readonly dryRun: boolean;
  readonly startedAt: string;
  readonly summary: unknown;
}): SubtitleRunRow {
  db()
    .prepare(
      `INSERT INTO subtitle_runs (id, actor, dry_run, started_at_ms, summary_json)
       VALUES (?, ?, ?, epoch_ms(?), ?)`,
    )
    .run(
      input.id,
      input.actor,
      input.dryRun ? 1 : 0,
      input.startedAt,
      JSON.stringify(input.summary ?? {}),
    );
  return selectSubtitleRun(input.id) as SubtitleRunRow;
}

export function finishSubtitleRun(input: {
  readonly id: string;
  readonly finishedAt: string;
  readonly summary: unknown;
}): SubtitleRunRow | null {
  db()
    .prepare(
      `UPDATE subtitle_runs
          SET state = 'done', finished_at_ms = epoch_ms(?), summary_json = ?
        WHERE id = ?`,
    )
    .run(input.finishedAt, JSON.stringify(input.summary ?? {}), input.id);
  return selectSubtitleRun(input.id);
}

/**
 * Close a subtitle run that a stopped process left claiming to run.
 *
 * Called at server start, where no run can be active: the row becomes failed,
 * any planned write from it becomes failed, and the reason is the standard
 * interrupted marker so the journal stays honest instead of showing a run that
 * never finishes.
 */
export function recoverInterruptedSubtitleRuns(
  at: string,
  reason = "interrupted: the process stopped before this run finished",
): number {
  return txWith(db(), (database) => {
    const running = database
      .prepare("SELECT COUNT(*) AS count FROM subtitle_runs WHERE state = 'running'")
      .get() as { count: number } | undefined;
    if ((running?.count ?? 0) === 0) return 0;
    database
      .prepare(
        `UPDATE subtitle_writes
            SET outcome = 'failed', code = 'interrupted', reason = ?
          WHERE outcome = 'planned'
            AND run_id IN (SELECT id FROM subtitle_runs WHERE state = 'running')`,
      )
      .run(reason);
    const result = database
      .prepare(
        `UPDATE subtitle_runs
            SET state = 'failed', finished_at_ms = epoch_ms(?), reason = ?
          WHERE state = 'running'`,
      )
      .run(at, reason);
    return Number(result.changes);
  });
}

export function selectSubtitleRun(id: string): SubtitleRunRow | null {
  const row = db()
    .prepare(
      `SELECT id, actor, dry_run, started_at, finished_at, summary_json
         FROM subtitle_runs WHERE id = ?`,
    )
    .get(id) as unknown as SubtitleRunRow | undefined;
  return row ?? null;
}

export function listSubtitleRuns(limit = 50): SubtitleRunRow[] {
  return db()
    .prepare(
      `SELECT id, actor, dry_run, started_at, finished_at, summary_json
         FROM subtitle_runs ORDER BY started_at_ms DESC, id DESC LIMIT ?`,
    )
    .all(limit) as unknown as SubtitleRunRow[];
}

export interface SubtitleWriteInsert {
  readonly runId: string;
  readonly catalogKey: string;
  readonly mediaType: "movie" | "tv";
  readonly mediaPath: string;
  readonly language: string;
  readonly flags: string;
  readonly provider: string | null;
  readonly providerFileId: string | null;
  readonly targetPath: string;
  readonly backupPath: string | null;
  readonly sha256: string | null;
  readonly bytes: number | null;
  readonly outcome: "planned" | "written" | "refused" | "failed";
  readonly code: string | null;
  readonly reason: string | null;
  readonly at: string;
}

export function insertSubtitleWrite(input: SubtitleWriteInsert): SubtitleWriteRow {
  const result = db()
    .prepare(
      `INSERT INTO subtitle_writes
         (run_id, catalog_key, media_type, media_path, language, flags, provider,
          provider_file_id, target_path, backup_path, sha256, bytes, outcome, code, reason, at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, epoch_ms(?))`,
    )
    .run(
      input.runId,
      input.catalogKey,
      input.mediaType,
      input.mediaPath,
      input.language,
      input.flags,
      input.provider,
      input.providerFileId,
      input.targetPath,
      input.backupPath,
      input.sha256,
      input.bytes,
      input.outcome,
      input.code,
      input.reason,
      input.at,
    );
  const row = selectSubtitleWrite(Number(result.lastInsertRowid));
  if (row === null) throw new Error("a subtitle write row is missing after its insert");
  return row;
}

export function finishSubtitleWrite(input: {
  readonly id: number;
  readonly outcome: "written" | "failed";
  readonly code: string | null;
  readonly reason: string | null;
}): SubtitleWriteRow {
  db()
    .prepare(
      `UPDATE subtitle_writes
          SET outcome = ?, code = ?, reason = ?
        WHERE id = ? AND outcome = 'planned'`,
    )
    .run(input.outcome, input.code, input.reason, input.id);
  const row = selectSubtitleWrite(input.id);
  if (row === null) throw new Error(`subtitle write ${input.id} disappeared while finishing`);
  return row;
}

export function markSubtitleWriteUndone(input: {
  readonly id: number;
  readonly at: string;
}): SubtitleWriteRow {
  db()
    .prepare(
      `UPDATE subtitle_writes
          SET outcome = 'undone', code = NULL, reason = NULL, at_ms = epoch_ms(?)
        WHERE id = ? AND outcome = 'written'`,
    )
    .run(input.at, input.id);
  const row = selectSubtitleWrite(input.id);
  if (row === null) throw new Error(`subtitle write ${input.id} disappeared during undo`);
  return row;
}

export function selectSubtitleWrite(id: number): SubtitleWriteRow | null {
  const row = db()
    .prepare(`SELECT ${WRITE_COLUMNS} FROM subtitle_writes WHERE id = ?`)
    .get(id) as unknown as SubtitleWriteRow | undefined;
  return row ?? null;
}

export function selectSubtitleWritesForRun(runId: string): SubtitleWriteRow[] {
  return db()
    .prepare(`SELECT ${WRITE_COLUMNS} FROM subtitle_writes WHERE run_id = ? ORDER BY id`)
    .all(runId) as unknown as SubtitleWriteRow[];
}

export function selectRecentSubtitleWrites(limit = 100): SubtitleWriteRow[] {
  return db()
    .prepare(
      `SELECT ${WRITE_COLUMNS} FROM subtitle_writes ORDER BY id DESC LIMIT ?`,
    )
    .all(limit) as unknown as SubtitleWriteRow[];
}
