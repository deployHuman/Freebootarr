/**
 * The wanted-acquisition attempt journal.
 *
 * One row per attempted wanted item, written after the search/decision/grab
 * attempt settles. The job reads the newest row to apply a retry cooldown and
 * the job run's summary remains the per-tick view. Decisions stay the
 * per-candidate record; this is the per-item outcome.
 */

import { CONFIG } from "../config/index.js";
import { db } from "../db.js";
import type { MediaType } from "../domain.js";

export const WANTED_ACQUIRE_OUTCOMES = [
  "grabbed",
  "no_match",
  "refused",
  "error",
  "skipped",
] as const;
export type WantedAcquireOutcome = (typeof WANTED_ACQUIRE_OUTCOMES)[number];

export interface WantedAcquireAttemptRow {
  id: number;
  wanted_id: string;
  subject_id: string;
  media_type: MediaType;
  at: string;
  outcome: WantedAcquireOutcome;
  decision_id: number | null;
  grab_id: string | null;
  release_identity: string | null;
  detail: string | null;
  run_id: string | null;
}

export interface WantedAcquireAttemptInput {
  readonly wantedId: string;
  readonly subjectId: string;
  readonly mediaType: MediaType;
  readonly at: string;
  readonly outcome: WantedAcquireOutcome;
  readonly decisionId?: number | null;
  readonly grabId?: string | null;
  readonly releaseIdentity?: string | null;
  readonly detail?: string | null;
  readonly runId?: string | null;
}

const COLUMNS =
  "id, wanted_id, subject_id, media_type, at, outcome, decision_id, grab_id, release_identity, detail, run_id";

export function insertWantedAcquireAttempt(input: WantedAcquireAttemptInput): WantedAcquireAttemptRow {
  const result = db()
    .prepare(
      `INSERT INTO wanted_acquire_attempts
         (wanted_id, subject_id, media_type, at_ms, outcome, decision_id, grab_id,
          release_identity, detail, run_id)
       VALUES (?, ?, ?, epoch_ms(?), ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.wantedId,
      input.subjectId,
      input.mediaType,
      input.at,
      input.outcome,
      input.decisionId ?? null,
      input.grabId ?? null,
      input.releaseIdentity ?? null,
      input.detail ?? null,
      input.runId ?? null,
    );
  const row = selectWantedAcquireAttempt(Number(result.lastInsertRowid));
  if (row === null) throw new Error("a wanted-acquire attempt row is missing after its insert");
  return row;
}

export function selectWantedAcquireAttempt(id: number): WantedAcquireAttemptRow | null {
  const row = db()
    .prepare(`SELECT ${COLUMNS} FROM wanted_acquire_attempts WHERE id = ?`)
    .get(id) as unknown as WantedAcquireAttemptRow | undefined;
  return row ?? null;
}

export function selectLatestWantedAcquireAttempt(wantedId: string): WantedAcquireAttemptRow | null {
  const row = db()
    .prepare(
      `SELECT ${COLUMNS} FROM wanted_acquire_attempts
        WHERE wanted_id = ? ORDER BY at_ms DESC, id DESC LIMIT 1`,
    )
    .get(wantedId) as unknown as WantedAcquireAttemptRow | undefined;
  return row ?? null;
}

/**
 * The newest attempt for each wanted id, in one query.
 *
 * The wanted list returns a page of items and each card needs its status; a
 * per-item query would turn one page read into a page of statements.
 */
export function selectLatestWantedAcquireAttempts(
  wantedIds: readonly string[],
): Map<string, WantedAcquireAttemptRow> {
  const unique = [...new Set(wantedIds)];
  if (unique.length === 0) return new Map();
  const placeholders = unique.map(() => "?").join(", ");
  const rows = db()
    .prepare(
      `SELECT ${COLUMNS} FROM (
         SELECT ${COLUMNS},
                ROW_NUMBER() OVER (PARTITION BY wanted_id ORDER BY at_ms DESC, id DESC) AS rank
           FROM wanted_acquire_attempts
          WHERE wanted_id IN (${placeholders})
       ) WHERE rank = 1`,
    )
    .all(...unique) as unknown as WantedAcquireAttemptRow[];
  return new Map(rows.map((row) => [row.wanted_id, row]));
}

export function selectWantedAcquireAttempts(options: {
  readonly wantedId?: string | undefined;
  readonly limit?: number | undefined;
} = {}): WantedAcquireAttemptRow[] {
  const limit = options.limit ?? CONFIG.list.defaultLimit.default;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError("limit must be a positive integer");
  }
  if (options.wantedId !== undefined) {
    return db()
      .prepare(
        `SELECT ${COLUMNS} FROM wanted_acquire_attempts
          WHERE wanted_id = ? ORDER BY at_ms DESC, id DESC LIMIT ?`,
      )
      .all(options.wantedId, limit) as unknown as WantedAcquireAttemptRow[];
  }
  return db()
    .prepare(`SELECT ${COLUMNS} FROM wanted_acquire_attempts ORDER BY at_ms DESC, id DESC LIMIT ?`)
    .all(limit) as unknown as WantedAcquireAttemptRow[];
}
