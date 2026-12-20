/**
 * The candidate inbox's statements.
 *
 * A candidate is a subject the media server's favourites point at — an artist,
 * a film or a series — and the evidence rows are the individual hearted items
 * that produced it. The sync upserts both in one transaction, so a repeated
 * read refreshes the observation time without creating a second suggestion.
 * The accept/reject decision is a status update, never a delete: the evidence
 * remains answerable after the person decided.
 *
 * As with every store here, only SQL lives in this module. The decision to
 * write, the actor and the audit event belong to `taste/candidates.ts`.
 */

import { CONFIG } from "../config/index.js";
import type { MediaType } from "../domain.js";
import { db, tx } from "../db.js";
import { sqlPlaceholders } from "./chunks.js";

export interface TasteCandidateIdentity {
  readonly mediaType: MediaType;
  readonly subjectKind: string;
  readonly provider: string;
  readonly subjectId: string;
}

export interface TasteCandidateFilter {
  readonly status?: string;
  readonly mediaType?: MediaType;
  /** Accepted, already-seeded or already-blocked: the candidate overlaps taste. */
  readonly overlap?: boolean;
}

export interface TasteCandidateRow {
  id: number;
  source: string;
  instance_id: string;
  media_type: string;
  subject_kind: string;
  provider: string;
  subject_id: string;
  name: string | null;
  disambiguation: string | null;
  status: string;
  reason: string | null;
  created_at: string;
  updated_at: string;
  decided_at: string | null;
  decided_by: string | null;
}

export interface TasteCandidateSummaryRow {
  status: string;
  reason: string | null;
  media_type: string;
  count: number;
}

export interface TasteCandidateEvidenceRow {
  candidate_id: number;
  user_id: string;
  item_id: string;
  item_type: string;
  item_name: string;
  album_name: string | null;
  observed_at: string;
}

export interface TasteCandidateEvidenceInput {
  readonly candidateId: number;
  readonly userId: string;
  readonly itemId: string;
  readonly itemType: string;
  readonly itemName: string;
  readonly albumName: string | null;
  readonly observedAt: string;
}

export interface TasteCandidateWrite {
  readonly name: string | null;
  readonly disambiguation: string | null;
  readonly status: string;
  readonly reason: string | null;
  readonly updatedAt: string;
}

const COLUMNS =
  "id, source, instance_id, media_type, subject_kind, provider, subject_id, " +
  "name, disambiguation, status, reason, created_at, updated_at, decided_at, " +
  "decided_by";

const EVIDENCE_COLUMNS =
  "candidate_id, user_id, item_id, item_type, item_name, album_name, observed_at";

function pageLimit(limit: number | undefined): number {
  if (limit === undefined) return CONFIG.list.maxLimit.default;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError("limit must be a positive integer");
  }
  return Math.min(limit, CONFIG.list.maxLimit.default);
}

export function selectTasteCandidateRows(
  filter: TasteCandidateFilter | undefined,
  limit?: number,
  offset = 0,
): TasteCandidateRow[] {
  if (!Number.isInteger(offset) || offset < 0) {
    throw new RangeError("offset must not be negative");
  }
  const { where, params } = filterClause(filter);
  return db()
    .prepare(
      `SELECT ${COLUMNS} FROM taste_candidates${where}
       ORDER BY updated_at_ms DESC, id DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, pageLimit(limit), offset) as unknown as TasteCandidateRow[];
}

export function countTasteCandidateRows(
  filter: TasteCandidateFilter | undefined,
): number {
  const { where, params } = filterClause(filter);
  const row = db()
    .prepare(`SELECT count(*) AS count FROM taste_candidates${where}`)
    .get(...params) as { count: number } | undefined;
  return Number(row?.count ?? 0);
}

function filterClause(filter: TasteCandidateFilter | undefined): {
  where: string;
  params: (string | number)[];
} {
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  if (filter?.status !== undefined) {
    clauses.push("status = ?");
    params.push(filter.status);
  }
  if (filter?.mediaType !== undefined) {
    clauses.push("media_type = ?");
    params.push(filter.mediaType);
  }
  if (filter?.overlap === true) {
    clauses.push(
      "(status = 'accepted' OR (status = 'ignored' AND reason IN ('already-seed','already-blocked')))",
    );
  }
  return { where: clauses.length === 0 ? "" : ` WHERE ${clauses.join(" AND ")}`, params };
}

export function selectTasteCandidateRow(id: number): TasteCandidateRow | undefined {
  return db()
    .prepare(`SELECT ${COLUMNS} FROM taste_candidates WHERE id = ?`)
    .get(id) as unknown as TasteCandidateRow | undefined;
}

export function selectTasteCandidateBySubject(
  source: string,
  instanceId: string,
  identity: TasteCandidateIdentity,
): TasteCandidateRow | undefined {
  return db()
    .prepare(
      `SELECT ${COLUMNS} FROM taste_candidates
       WHERE source = ? AND instance_id = ? AND media_type = ? AND subject_kind = ?
         AND provider = ? AND subject_id = ?`,
    )
    .get(
      source,
      instanceId,
      identity.mediaType,
      identity.subjectKind,
      identity.provider,
      identity.subjectId,
    ) as unknown as TasteCandidateRow | undefined;
}

export function selectTasteCandidateEvidence(
  candidateIds: readonly number[],
): TasteCandidateEvidenceRow[] {
  if (candidateIds.length === 0) return [];
  const placeholders = sqlPlaceholders(candidateIds.length);
  return db()
    .prepare(
      `SELECT ${EVIDENCE_COLUMNS} FROM taste_candidate_evidence
       WHERE candidate_id IN (${placeholders})
       ORDER BY observed_at_ms DESC, item_name`,
    )
    .all(...candidateIds) as unknown as TasteCandidateEvidenceRow[];
}

export function countTasteCandidatesByStatus(): Record<string, number> {
  const rows = db()
    .prepare("SELECT status, count(*) AS count FROM taste_candidates GROUP BY status")
    .all() as { status: string; count: number }[];
  const counts: Record<string, number> = {
    pending: 0,
    accepted: 0,
    rejected: 0,
    ignored: 0,
  };
  for (const row of rows) counts[row.status] = Number(row.count);
  return counts;
}

export function selectTasteCandidateSummary(): TasteCandidateSummaryRow[] {
  const rows = db()
    .prepare(
      "SELECT status, reason, media_type, count(*) AS count FROM taste_candidates " +
        "GROUP BY status, reason, media_type",
    )
    .all() as unknown as { status: string; reason: string | null; media_type: string; count: number }[];
  return rows.map((row) => ({ ...row, count: Number(row.count) }));
}

/** What a sync or a decision can do in one transaction. */
export interface TasteCandidateWriter {
  readBySubject(
    source: string,
    instanceId: string,
    identity: TasteCandidateIdentity,
  ): TasteCandidateRow | undefined;
  readById(id: number): TasteCandidateRow | undefined;
  insert(row: {
    source: string;
    instanceId: string;
    mediaType: string;
    subjectKind: string;
    provider: string;
    subjectId: string;
    name: string | null;
    disambiguation: string | null;
    status: string;
    reason: string | null;
    createdAt: string;
    updatedAt: string;
  }): number;
  update(id: number, write: TasteCandidateWrite): void;
  upsertEvidence(evidence: readonly TasteCandidateEvidenceInput[]): void;
  setStatus(
    id: number,
    status: string,
    reason: string | null,
    decidedAt: string | null,
    decidedBy: string | null,
    updatedAt: string,
  ): boolean;
}

export function inTasteCandidateTransaction<T>(
  run: (writer: TasteCandidateWriter) => T,
): T {
  return tx((database) => {
    const readBySubject = database.prepare(
      `SELECT ${COLUMNS} FROM taste_candidates
       WHERE source = ? AND instance_id = ? AND media_type = ? AND subject_kind = ?
         AND provider = ? AND subject_id = ?`,
    );
    const readById = database.prepare(
      `SELECT ${COLUMNS} FROM taste_candidates WHERE id = ?`,
    );
    const insert = database.prepare(
      `INSERT INTO taste_candidates
         (source, instance_id, media_type, subject_kind, provider, subject_id,
          name, disambiguation, status, reason, created_at_ms, updated_at_ms, decided_at_ms,
          decided_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, epoch_ms(?), epoch_ms(?), NULL, NULL)`,
    );
    const update = database.prepare(
      `UPDATE taste_candidates
       SET name = ?, disambiguation = ?, status = ?, reason = ?, updated_at_ms = epoch_ms(?)
       WHERE id = ?`,
    );
    const setStatus = database.prepare(
      `UPDATE taste_candidates
       SET status = ?, reason = ?, decided_at_ms = epoch_ms(?), decided_by = ?, updated_at_ms = epoch_ms(?)
       WHERE id = ?`,
    );
    const upsert = database.prepare(
      `INSERT INTO taste_candidate_evidence
         (candidate_id, user_id, item_id, item_type, item_name, album_name, observed_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, epoch_ms(?))
       ON CONFLICT(candidate_id, user_id, item_id) DO UPDATE SET
         item_type = excluded.item_type,
         item_name = excluded.item_name,
         album_name = excluded.album_name,
         observed_at_ms = excluded.observed_at_ms`,
    );

    return run({
      readBySubject(source, instanceId, identity) {
        return readBySubject.get(
          source,
          instanceId,
          identity.mediaType,
          identity.subjectKind,
          identity.provider,
          identity.subjectId,
        ) as unknown as TasteCandidateRow | undefined;
      },
      readById(id) {
        return readById.get(id) as unknown as TasteCandidateRow | undefined;
      },
      insert(row) {
        const result = insert.run(
          row.source,
          row.instanceId,
          row.mediaType,
          row.subjectKind,
          row.provider,
          row.subjectId,
          row.name,
          row.disambiguation,
          row.status,
          row.reason,
          row.createdAt,
          row.updatedAt,
        );
        return Number(result.lastInsertRowid);
      },
      update(id, write) {
        update.run(
          write.name,
          write.disambiguation,
          write.status,
          write.reason,
          write.updatedAt,
          id,
        );
      },
      upsertEvidence(evidence) {
        for (const entry of evidence) {
          upsert.run(
            entry.candidateId,
            entry.userId,
            entry.itemId,
            entry.itemType,
            entry.itemName,
            entry.albumName,
            entry.observedAt,
          );
        }
      },
      setStatus(id, status, reason, decidedAt, decidedBy, updatedAt) {
        return Number(setStatus.run(status, reason, decidedAt, decidedBy, updatedAt, id).changes) > 0;
      },
    });
  });
}
