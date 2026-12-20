/**
 * The music-enrichment queue.
 *
 * Importing a music album (or selecting existing albums during a migration)
 * writes one row per catalog key. The `music-enrich` job claims pending rows,
 * marks a row `running`, and records the terminal state with the release MBID
 * and any review/error detail. Re-enqueueing a key resets it to pending.
 */

import { CONFIG } from "../config/index.js";
import { db } from "../db.js";

export const MUSIC_ENRICHMENT_STATUS = Object.freeze({
  pending: "pending",
  running: "running",
  review: "review",
  done: "done",
  failed: "failed",
  skipped: "skipped",
} as const);
export type MusicEnrichmentStatus =
  (typeof MUSIC_ENRICHMENT_STATUS)[keyof typeof MUSIC_ENRICHMENT_STATUS];
export const MUSIC_ENRICHMENT_STATUSES: readonly MusicEnrichmentStatus[] =
  Object.values(MUSIC_ENRICHMENT_STATUS);
const MUSIC_ENRICHMENT_STATUS_SET: ReadonlySet<string> = new Set(MUSIC_ENRICHMENT_STATUSES);

export function isMusicEnrichmentStatus(value: unknown): value is MusicEnrichmentStatus {
  return typeof value === "string" && MUSIC_ENRICHMENT_STATUS_SET.has(value);
}

export interface MusicEnrichmentRow {
  catalog_key: string;
  media_type: "music";
  subject_id: string;
  root: string;
  decision_id: number | null;
  wanted_id: string | null;
  status: MusicEnrichmentStatus;
  attempts: number;
  next_attempt_at: string | null;
  release_mbid: string | null;
  last_error: string | null;
  enqueued_at: string;
  updated_at: string;
  processed_at: string | null;
  run_id: string | null;
  detail_json: string | null;
}

export interface MusicEnrichmentInput {
  readonly catalogKey: string;
  readonly subjectId: string;
  readonly root: string;
  readonly decisionId?: number | null;
  readonly wantedId?: string | null;
  readonly at: string;
}

const COLUMNS =
  "catalog_key, media_type, subject_id, root, decision_id, wanted_id, status, attempts, " +
  "next_attempt_at, release_mbid, last_error, enqueued_at, updated_at, processed_at, run_id, detail_json";

export function enqueueMusicEnrichment(input: MusicEnrichmentInput): MusicEnrichmentRow {
  db()
    .prepare(
      `INSERT INTO music_enrichment
         (catalog_key, media_type, subject_id, root, decision_id, wanted_id, status,
          attempts, next_attempt_at_ms, release_mbid, last_error, enqueued_at_ms, updated_at_ms,
          processed_at_ms, run_id, detail_json)
       VALUES (?, 'music', ?, ?, ?, ?, 'pending', 0, NULL, NULL, NULL, epoch_ms(?), epoch_ms(?), NULL, NULL, NULL)
       ON CONFLICT (catalog_key) DO UPDATE SET
         subject_id = excluded.subject_id,
         root = excluded.root,
         decision_id = COALESCE(excluded.decision_id, music_enrichment.decision_id),
         wanted_id = COALESCE(excluded.wanted_id, music_enrichment.wanted_id),
         status = 'pending',
         attempts = 0,
         next_attempt_at_ms = NULL,
         last_error = NULL,
         enqueued_at_ms = excluded.enqueued_at_ms,
         updated_at_ms = excluded.updated_at_ms,
         processed_at_ms = NULL,
         run_id = NULL`,
    )
    .run(
      input.catalogKey,
      input.subjectId,
      input.root,
      input.decisionId ?? null,
      input.wantedId ?? null,
      input.at,
      input.at,
    );
  const row = selectMusicEnrichment(input.catalogKey);
  if (row === null) throw new Error("a music-enrichment row is missing after its enqueue");
  return row;
}

/** Remove the queue row after a complete per-album revert: the album is unenriched again. */
export function removeMusicEnrichmentRun(catalogKey: string, runId: string): void {
  db()
    .prepare("DELETE FROM music_enrichment WHERE catalog_key = ? AND run_id = ?")
    .run(catalogKey, runId);
}

export function selectMusicEnrichment(catalogKey: string): MusicEnrichmentRow | null {
  const row = db()
    .prepare(`SELECT ${COLUMNS} FROM music_enrichment WHERE catalog_key = ?`)
    .get(catalogKey) as unknown as MusicEnrichmentRow | undefined;
  return row ?? null;
}

/**
 * Rows a worker may claim: pending (including a retry whose next attempt has
 * arrived) or rows left `running` by a process that stopped before finishing.
 */
export function selectDueMusicEnrichment(now: string, limit: number): MusicEnrichmentRow[] {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError("limit must be a positive integer");
  return db()
    .prepare(
      `SELECT ${COLUMNS} FROM music_enrichment
        WHERE status IN ('pending', 'running')
          AND (status = 'running' OR next_attempt_at_ms IS NULL OR next_attempt_at_ms <= epoch_ms(?))
        ORDER BY enqueued_at_ms, catalog_key
        LIMIT ?`,
    )
    .all(now, limit) as unknown as MusicEnrichmentRow[];
}

export function selectMusicEnrichmentRows(options: {
  readonly status?: MusicEnrichmentStatus | undefined;
  readonly attention?: boolean | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
  readonly order?: "oldest" | "recent" | undefined;
} = {}): MusicEnrichmentRow[] {
  const limit = options.limit ?? CONFIG.list.defaultLimit.default;
  const offset = options.offset ?? 0;
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError("limit must be a positive integer");
  if (!Number.isInteger(offset) || offset < 0) throw new RangeError("offset must be a non-negative integer");
  const order =
    options.order === "recent"
      ? "ORDER BY updated_at_ms DESC, catalog_key DESC"
      : "ORDER BY enqueued_at_ms, catalog_key";
  if (options.attention === true) {
    return db()
      .prepare(
        `SELECT ${COLUMNS} FROM music_enrichment WHERE status IN ('review', 'failed')
          ${order} LIMIT ? OFFSET ?`,
      )
      .all(limit, offset) as unknown as MusicEnrichmentRow[];
  }
  if (options.status !== undefined) {
    return db()
      .prepare(
        `SELECT ${COLUMNS} FROM music_enrichment WHERE status = ?
          ${order} LIMIT ? OFFSET ?`,
      )
      .all(options.status, limit, offset) as unknown as MusicEnrichmentRow[];
  }
  return db()
    .prepare(`SELECT ${COLUMNS} FROM music_enrichment ${order} LIMIT ? OFFSET ?`)
    .all(limit, offset) as unknown as MusicEnrichmentRow[];
}

export function countMusicEnrichmentByStatus(): Record<MusicEnrichmentStatus, number> {
  const counts: Record<MusicEnrichmentStatus, number> = {
    pending: 0,
    running: 0,
    review: 0,
    done: 0,
    failed: 0,
    skipped: 0,
  };
  const rows = db()
    .prepare("SELECT status, COUNT(*) AS total FROM music_enrichment GROUP BY status")
    .all() as unknown as { status: string; total: number }[];
  for (const row of rows) {
    if (isMusicEnrichmentStatus(row.status)) counts[row.status] = Number(row.total);
  }
  return counts;
}

export function selectMusicEnrichmentCatalogKeys(): string[] {
  const rows = db()
    .prepare("SELECT catalog_key FROM music_enrichment")
    .all() as unknown as { catalog_key: string }[];
  return rows.map((row) => row.catalog_key);
}

/** Claim one row: the scheduler runs one attempt at a time, and the status guard prevents a second worker. */
export function claimMusicEnrichment(catalogKey: string, runId: string, at: string): MusicEnrichmentRow | null {
  const result = db()
    .prepare(
      `UPDATE music_enrichment
          SET status = 'running', attempts = attempts + 1, run_id = ?, updated_at_ms = epoch_ms(?)
        WHERE catalog_key = ? AND status IN ('pending', 'running')`,
    )
    .run(runId, at, catalogKey);
  if (Number(result.changes) === 0) return null;
  return selectMusicEnrichment(catalogKey);
}

/**
 * Hand a claimed row back without spending an attempt.
 *
 * A provider outage is not the album's fault: counting it would fail an album
 * merely because MusicBrainz was busy eight passes in a row. The row returns to
 * `pending` with the same attempt count, its failure recorded for a person to
 * see, and the next scheduled pass retries the same album first.
 */
export function releaseMusicEnrichmentClaim(input: {
  readonly catalogKey: string;
  readonly runId: string;
  readonly at: string;
  readonly lastError: string;
  readonly nextAttemptAt: string | null;
  readonly releaseMbid?: string | null;
  readonly detail?: Record<string, unknown> | null;
}): MusicEnrichmentRow | null {
  db()
    .prepare(
      `UPDATE music_enrichment
          SET status = 'pending',
              attempts = CASE WHEN attempts > 0 THEN attempts - 1 ELSE 0 END,
              release_mbid = COALESCE(?, release_mbid),
              last_error = ?,
              next_attempt_at_ms = epoch_ms(?),
              detail_json = COALESCE(?, detail_json),
              updated_at_ms = epoch_ms(?),
              run_id = NULL,
              processed_at_ms = NULL
        WHERE catalog_key = ? AND run_id = ? AND status = 'running'`,
    )
    .run(
      input.releaseMbid ?? null,
      input.lastError,
      input.nextAttemptAt,
      input.detail === undefined || input.detail === null ? null : JSON.stringify(input.detail),
      input.at,
      input.catalogKey,
      input.runId,
    );
  return selectMusicEnrichment(input.catalogKey);
}

export function finishMusicEnrichment(input: {
  readonly catalogKey: string;
  readonly status: Exclude<MusicEnrichmentStatus, "running">;
  readonly at: string;
  readonly releaseMbid?: string | null;
  readonly lastError?: string | null;
  readonly nextAttemptAt?: string | null;
  readonly detail?: Record<string, unknown> | null;
  readonly processed?: boolean;
}): MusicEnrichmentRow | null {
  db()
    .prepare(
      `UPDATE music_enrichment
          SET status = ?, release_mbid = COALESCE(?, release_mbid), last_error = ?,
              next_attempt_at_ms = epoch_ms(?), detail_json = ?, updated_at_ms = epoch_ms(?),
              processed_at_ms = CASE WHEN ? THEN epoch_ms(?) ELSE processed_at_ms END
        WHERE catalog_key = ?`,
    )
    .run(
      input.status,
      input.releaseMbid ?? null,
      input.lastError ?? null,
      input.nextAttemptAt ?? null,
      input.detail === undefined || input.detail === null ? null : JSON.stringify(input.detail),
      input.at,
      input.processed === true ? 1 : 0,
      input.at,
      input.catalogKey,
    );
  return selectMusicEnrichment(input.catalogKey);
}
