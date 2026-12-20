/**
 * Inbox shaping for taste candidates: rows, evidence and summary counts.
 */

import type { MediaType } from "../domain.js";
import {
  countTasteCandidateRows,
  selectTasteCandidateEvidence,
  selectTasteCandidateRows,
  selectTasteCandidateSummary,
  type TasteCandidateEvidenceRow,
  type TasteCandidateFilter,
  type TasteCandidateRow,
  type TasteCandidateSummaryRow,
} from "../persist/taste-candidates.js";
import {
  TASTE_CANDIDATE_RELATIONS,
  TASTE_CANDIDATE_RELATION,
  TASTE_CANDIDATE_STATUS,
  type TasteCandidateEvidenceView,
  type TasteCandidateInbox,
  type TasteCandidateProvider,
  type TasteCandidateRelation,
  type TasteCandidateStatus,
  type TasteCandidateSubjectKind,
  type TasteCandidateView,
} from "./candidates-model.js";

function relationOf(status: string, reason: string | null): TasteCandidateRelation {
  if (status === TASTE_CANDIDATE_STATUS.pending) return TASTE_CANDIDATE_RELATION.new;
  if (status === TASTE_CANDIDATE_STATUS.accepted) return TASTE_CANDIDATE_RELATION.accepted;
  if (status === TASTE_CANDIDATE_STATUS.rejected) return TASTE_CANDIDATE_RELATION.rejected;
  if (status === TASTE_CANDIDATE_STATUS.ignored) {
    if (reason === "already-seed") return TASTE_CANDIDATE_RELATION["in-taste"];
    if (reason === "already-blocked") return TASTE_CANDIDATE_RELATION.blocked;
  }
  return TASTE_CANDIDATE_RELATION.ignored;
}

function summarize(rows: readonly TasteCandidateSummaryRow[]): {
  counts: Record<string, number>;
  relations: Record<string, number>;
  mediaCounts: Record<string, number>;
} {
  const counts: Record<string, number> = {
    [TASTE_CANDIDATE_STATUS.pending]: 0,
    [TASTE_CANDIDATE_STATUS.accepted]: 0,
    [TASTE_CANDIDATE_STATUS.rejected]: 0,
    [TASTE_CANDIDATE_STATUS.ignored]: 0,
  };
  const relations: Record<string, number> = Object.fromEntries(
    TASTE_CANDIDATE_RELATIONS.map((relation) => [relation, 0]),
  );
  const mediaCounts: Record<string, number> = { music: 0, movie: 0, tv: 0 };
  for (const row of rows) {
    const count = Number(row.count);
    counts[row.status] = (counts[row.status] ?? 0) + count;
    const relation = relationOf(row.status, row.reason);
    relations[relation] = (relations[relation] ?? 0) + count;
    mediaCounts[row.media_type] = (mediaCounts[row.media_type] ?? 0) + count;
  }
  return { counts, relations, mediaCounts };
}

function evidenceView(row: TasteCandidateEvidenceRow): TasteCandidateEvidenceView {
  return {
    userId: row.user_id,
    itemId: row.item_id,
    itemType: row.item_type,
    itemName: row.item_name,
    albumName: row.album_name,
    observedAt: row.observed_at,
  };
}

export function candidateView(
  row: TasteCandidateRow,
  evidence: readonly TasteCandidateEvidenceRow[],
): TasteCandidateView {
  return {
    id: row.id,
    source: row.source,
    instanceId: row.instance_id,
    mediaType: row.media_type as MediaType,
    subjectKind: row.subject_kind as TasteCandidateSubjectKind,
    provider: row.provider as TasteCandidateProvider,
    subjectId: row.subject_id,
    mbid: row.provider === "musicbrainz" ? row.subject_id : null,
    name: row.name,
    disambiguation: row.disambiguation,
    status: row.status as TasteCandidateStatus,
    relation: relationOf(row.status, row.reason),
    reason: row.reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    decidedAt: row.decided_at,
    decidedBy: row.decided_by,
    evidence: evidence.filter((entry) => entry.candidate_id === row.id).map(evidenceView),
  };
}

export function listTasteCandidateInbox(
  filter?: TasteCandidateFilter,
  limit?: number,
  offset?: number,
): TasteCandidateInbox {
  const rows = selectTasteCandidateRows(filter, limit, offset);
  const evidence = selectTasteCandidateEvidence(rows.map((row) => row.id));
  const summary = summarize(selectTasteCandidateSummary());
  return {
    candidates: rows.map((row) => candidateView(row, evidence)),
    total: countTasteCandidateRows(filter),
    ...summary,
  };
}
