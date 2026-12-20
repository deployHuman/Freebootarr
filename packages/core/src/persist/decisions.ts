/**
 * The `decisions` table's statements: the batch insert, the equality read, the
 * paged read and the three ledger reads.
 *
 * The record's rules stay in `decisions.ts`: validation and normalisation, the
 * JSON columns, the mapping from a row back to a decision, the page bounds and
 * the ledger's verdict. This file holds the SQL, the column list and the row
 * shapes, so the module a caller imports cannot reach the connection.
 *
 * A ledger read takes the caller's `where` fragments and binds their
 * parameters; the join shape and the newest-first order are here, while the
 * predicate that decides which rows count as evidence stays in `decisions.ts`,
 * because that predicate is the rule.
 *
 * The batch insert runs inside one transaction and hands the caller a closure
 * to call per row, so the `decision.recorded` events the caller appends join
 * the same transaction: one bad item rolls the rows and their events back
 * together.
 *
 * Single-writer only, like every store here: this opens the process `db()`
 * connection and never a second one. A worker gets an HTTP port, not this file.
 */

import { ACTION } from "../domain.js";
import { DOWNLOAD_STATE } from "../downloads/types.js";
import { db, tx } from "../db.js";

export interface DecisionRow {
  id: number;
  at: string;
  media_type: string;
  subject_kind: string;
  subject_id: string;
  subject_name: string;
  action: string;
  outcome: string;
  gate: string | null;
  reasons_json: string | null;
  quality_json: string | null;
  components_json: string | null;
  score: number | null;
  reason: string | null;
  run_id: string | null;
  release_indexer_id: string | null;
  release_guid: string | null;
  release_info_hash: string | null;
  release_size_bytes: number | null;
  release_identity: string | null;
}

const COLUMNS =
  "id, at, media_type, subject_kind, subject_id, subject_name, action, outcome, " +
  "gate, reasons_json, quality_json, components_json, score, reason, run_id, " +
  "release_indexer_id, release_guid, release_info_hash, release_size_bytes, release_identity";

const INSERT_SQL = `INSERT INTO decisions
  (at_ms, media_type, subject_kind, subject_id, subject_name, action, outcome,
   gate, reasons_json, quality_json, components_json, score, reason, run_id,
   release_indexer_id, release_guid, release_info_hash, release_size_bytes, release_identity)
  VALUES (epoch_ms(?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

/** The values one INSERT needs, named after the columns they fill. */
export interface DecisionInsert {
  at: string;
  mediaType: string;
  subjectKind: string;
  subjectId: string;
  subjectName: string;
  action: string;
  outcome: string;
  gate: string | null;
  reasonsJson: string | null;
  qualityJson: string | null;
  componentsJson: string | null;
  score: number | null;
  reason: string | null;
  runId: string | null;
  releaseIndexerId: string | null;
  releaseGuid: string | null;
  releaseInfoHash: string | null;
  releaseSizeBytes: number | null;
  releaseIdentity: string | null;
}

/**
 * Run `write` inside one transaction, handing it the batch insert to call once
 * per row. The closure returns the id SQLite gave the row, which is what the
 * caller needs to append its `decision.recorded` event.
 */
export function inDecisionTransaction<T>(
  write: (insert: (row: DecisionInsert) => number) => T,
): T {
  return tx((database) => {
    const statement = database.prepare(INSERT_SQL);
    return write((row) => {
      const result = statement.run(
        row.at,
        row.mediaType,
        row.subjectKind,
        row.subjectId,
        row.subjectName,
        row.action,
        row.outcome,
        row.gate,
        row.reasonsJson,
        row.qualityJson,
        row.componentsJson,
        row.score,
        row.reason,
        row.runId,
        row.releaseIndexerId,
        row.releaseGuid,
        row.releaseInfoHash,
        row.releaseSizeBytes,
        row.releaseIdentity,
      );
      return Number(result.lastInsertRowid);
    });
  });
}

export interface DecisionOutcomeRow {
  media_type: string;
  subject_kind: string;
  subject_id: string;
  run_id: string | null;
  outcome: string;
  gate: string | null;
  reasons_json: string | null;
}

export interface DecisionScopeInput {
  readonly mediaType: string;
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly runId: string;
}

/** The key both the SQL reader and its caller group by. */
export function decisionScopeKey(input: DecisionScopeInput): string {
  return JSON.stringify([input.mediaType, input.subjectKind, input.subjectId, input.runId]);
}

/**
 * The grab decisions a wanted status summary reads, narrowed to the exact
 * subject and run each attempt named.
 *
 * A run id is shared by every item in a wanted-acquire pass, so matching only
 * on it would mix other subjects' candidate counts into this item's card.
 */
export function selectWantedDecisionOutcomes(
  inputs: readonly DecisionScopeInput[],
): DecisionOutcomeRow[] {
  const unique = new Map<string, DecisionScopeInput>();
  for (const input of inputs) {
    const key = decisionScopeKey(input);
    if (!unique.has(key)) unique.set(key, input);
  }
  if (unique.size === 0) return [];
  const clauses = [...unique.values()].map(
    () => "(media_type = ? AND subject_kind = ? AND subject_id = ? AND run_id = ?)",
  );
  const params: string[] = [];
  for (const input of unique.values()) {
    params.push(input.mediaType, input.subjectKind, input.subjectId, input.runId);
  }
  return db()
    .prepare(
      `SELECT media_type, subject_kind, subject_id, run_id, outcome, gate, reasons_json
         FROM decisions
        WHERE action = '${ACTION.grab}' AND (${clauses.join(" OR ")})
        ORDER BY id`,
    )
    .all(...params) as unknown as DecisionOutcomeRow[];
}

export function selectDecisionRow(id: number): DecisionRow | undefined {
  return db()
    .prepare(`SELECT ${COLUMNS} FROM decisions WHERE id = ?`)
    .get(id) as unknown as DecisionRow | undefined;
}

/**
 * One page of rows. The `where` clause and its parameters are the caller's —
 * this function does not decide what a query means, only how it is executed,
 * and the parameters are bound rather than interpolated.
 */
export function selectDecisionPage(input: {
  readonly where: readonly string[];
  readonly params: readonly (string | number)[];
  readonly limit: number;
  readonly offset: number;
}): DecisionRow[] {
  const sql =
    `SELECT ${COLUMNS} FROM decisions` +
    (input.where.length > 0 ? ` WHERE ${input.where.join(" AND ")}` : "") +
    " ORDER BY id DESC LIMIT ? OFFSET ?";
  return db()
    .prepare(sql)
    .all(...input.params, input.limit, input.offset) as unknown as DecisionRow[];
}

/**
 * A predicate over the three tables the ledger joins, plus its bound values.
 * The caller writes the predicate; the tables named here are `grab_attempts`,
 * `grabs` and `decisions`, so a fragment can refer to them unambiguously.
 */
export interface LedgerQuery {
  readonly where: readonly string[];
  readonly params: readonly (string | number)[];
}

/**
 * The outcome of the most recent attempt among the rows the predicate selects,
 * or undefined when it selects none.
 */
export function selectLatestGrabAttemptOutcome(
  input: LedgerQuery,
): string | undefined {
  const sql =
    "SELECT grab_attempts.outcome AS outcome" +
    " FROM grab_attempts" +
    " JOIN grabs ON grabs.id = grab_attempts.grab_id" +
    " JOIN decisions ON decisions.id = grabs.decision_id" +
    (input.where.length > 0 ? ` WHERE ${input.where.join(" AND ")}` : "") +
    " ORDER BY grab_attempts.at_ms DESC, grab_attempts.id DESC LIMIT 1";
  const row = db()
    .prepare(sql)
    .get(...input.params) as unknown as { outcome: string } | undefined;
  return row === undefined ? undefined : row.outcome;
}

/** How many attempts the predicate selects. */
export function countGrabAttempts(input: LedgerQuery): number {
  const sql =
    "SELECT COUNT(*) AS n" +
    " FROM grab_attempts" +
    " JOIN grabs ON grabs.id = grab_attempts.grab_id" +
    " JOIN decisions ON decisions.id = grabs.decision_id" +
    (input.where.length > 0 ? ` WHERE ${input.where.join(" AND ")}` : "");
  const row = db().prepare(sql).get(...input.params) as unknown as { n: number };
  return Number(row.n);
}

/**
 * A grab for this candidate reference that still counts as grabbed.
 *
 * Failed and vanished grabs are not evidence of a download; every other state
 * (queued through finished, cleaned after import) is. The release id is the
 * opaque candidate reference, so an unapproved manual grab recorded before the
 * ledger knew about approvals is still recognised.
 */
export function selectLiveGrabForRelease(releaseId: string): { state: string } | undefined {
  const row = db()
    .prepare(
      "SELECT state FROM grabs WHERE release_id = ?" +
        ` AND state NOT IN ('${DOWNLOAD_STATE.failed}','${DOWNLOAD_STATE.vanished}')` +
        " ORDER BY created_at_ms DESC, rowid DESC LIMIT 1",
    )
    .get(releaseId) as unknown as { state: string } | undefined;
  return row;
}

/** The newest decision the predicate selects, or undefined when it selects none. */
export function selectNewestDecisionId(input: LedgerQuery): number | undefined {
  const sql =
    "SELECT decisions.id AS id FROM decisions" +
    (input.where.length > 0 ? ` WHERE ${input.where.join(" AND ")}` : "") +
    " ORDER BY decisions.id DESC LIMIT 1";
  const row = db()
    .prepare(sql)
    .get(...input.params) as unknown as { id: number } | undefined;
  return row === undefined ? undefined : Number(row.id);
}
