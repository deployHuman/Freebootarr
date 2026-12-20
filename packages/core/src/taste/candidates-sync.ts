/**
 * Idempotent favourite sync and the status a repeat observation resolves to.
 *
 * Sync is idempotent. A repeated read refreshes the evidence and the display
 * facts; it does not create a second candidate. A rejection survives a later
 * sync, because the person's decision outranks a repeated observation.
 */

import {
  inTasteCandidateTransaction,
  selectTasteCandidateBySubject,
  type TasteCandidateIdentity,
  type TasteCandidateRow,
  type TasteCandidateWriter,
} from "../persist/taste-candidates.js";
import { requireTrimmedText } from "../validators.js";
import { findTasteArtist } from "./artists.js";
import {
  isFavouriteSource,
  TASTE_CANDIDATE_STATUS,
  type FavouriteCandidatePlan,
  type FavouriteSyncInput,
  type FavouriteSyncResult,
  type TasteCandidateStatus,
} from "./candidates-model.js";
import { planFavouriteCandidates } from "./candidates-mapping.js";

function conflictStatus(
  candidate: FavouriteCandidatePlan,
): { status: "ignored"; reason: "already-seed" | "already-blocked" } | null {
  if (
    candidate.mediaType !== "music" ||
    candidate.subjectKind !== "artist" ||
    candidate.provider !== "musicbrainz"
  ) {
    return null;
  }
  const saved = findTasteArtist(candidate.subjectId);
  if (saved === undefined) return null;
  return saved.role === "seed"
    ? { status: TASTE_CANDIDATE_STATUS.ignored, reason: "already-seed" }
    : { status: TASTE_CANDIDATE_STATUS.ignored, reason: "already-blocked" };
}

function nextStatus(
  existing: TasteCandidateRow | undefined,
  conflict: { status: "ignored"; reason: "already-seed" | "already-blocked" } | null,
): { status: TasteCandidateStatus; reason: string | null } {
  if (existing?.status === TASTE_CANDIDATE_STATUS.accepted) {
    return { status: TASTE_CANDIDATE_STATUS.accepted, reason: existing.reason };
  }
  if (existing?.status === TASTE_CANDIDATE_STATUS.rejected) {
    return { status: TASTE_CANDIDATE_STATUS.rejected, reason: existing.reason };
  }

  if (conflict !== null) return conflict;

  if (
    existing?.status === TASTE_CANDIDATE_STATUS.ignored &&
    (existing.reason === "already-seed" || existing.reason === "already-blocked")
  ) {
    // The artist left the list that made the candidate ignorable. The evidence
    // still points at them, so the suggestion becomes actionable again.
    return { status: TASTE_CANDIDATE_STATUS.pending, reason: null };
  }

  return {
    status:
      existing?.status === TASTE_CANDIDATE_STATUS.ignored
        ? TASTE_CANDIDATE_STATUS.ignored
        : TASTE_CANDIDATE_STATUS.pending,
    reason: existing?.status === TASTE_CANDIDATE_STATUS.ignored ? existing.reason : null,
  };
}

/**
 * Upsert one sync's candidates and evidence, or preview the same decision
 * without writing when `dryRun` is set.
 *
 * The dry run reads the same existing rows a write would read, so the counts a
 * person previews are the counts the next write would produce.
 */
export function syncFavouriteCandidates(input: FavouriteSyncInput): FavouriteSyncResult {
  if (!isFavouriteSource(input.source)) {
    throw new TypeError("source must be jellyfin, emby or plex");
  }
  const instanceId = requireTrimmedText(input.instanceId, "instanceId");
  const userId = requireTrimmedText(input.userId, "userId");
  requireTrimmedText(input.actor, "actor");
  const at = new Date().toISOString();
  const plan = planFavouriteCandidates(input.favourites);

  const counts: Record<TasteCandidateStatus, number> = {
    [TASTE_CANDIDATE_STATUS.pending]: 0,
    [TASTE_CANDIDATE_STATUS.accepted]: 0,
    [TASTE_CANDIDATE_STATUS.rejected]: 0,
    [TASTE_CANDIDATE_STATUS.ignored]: 0,
  };
  let alreadySeed = 0;
  let alreadyBlocked = 0;
  let evidence = 0;

  const apply = (writer?: TasteCandidateWriter): void => {
    for (const candidate of plan.candidates) {
      const identity: TasteCandidateIdentity = {
        mediaType: candidate.mediaType,
        subjectKind: candidate.subjectKind,
        provider: candidate.provider,
        subjectId: candidate.subjectId,
      };
      const existing =
        writer === undefined
          ? selectTasteCandidateBySubject(input.source, instanceId, identity)
          : writer.readBySubject(input.source, instanceId, identity);
      const conflict = conflictStatus(candidate);
      if (conflict?.reason === "already-seed") alreadySeed += 1;
      if (conflict?.reason === "already-blocked") alreadyBlocked += 1;
      const next = nextStatus(existing, conflict);
      counts[next.status] += 1;
      evidence += candidate.evidence.length;

      if (writer === undefined) continue;

      const id =
        existing === undefined
          ? writer.insert({
              source: input.source,
              instanceId,
              mediaType: candidate.mediaType,
              subjectKind: candidate.subjectKind,
              provider: candidate.provider,
              subjectId: candidate.subjectId,
              name: candidate.name,
              disambiguation: candidate.disambiguation,
              status: next.status,
              reason: next.reason,
              createdAt: at,
              updatedAt: at,
            })
          : existing.id;

      if (existing !== undefined) {
        writer.update(existing.id, {
          name: existing.name ?? candidate.name,
          disambiguation: existing.disambiguation ?? candidate.disambiguation,
          status: next.status,
          reason: next.reason,
          updatedAt: at,
        });
      }

      writer.upsertEvidence(
        candidate.evidence.map((entry) => ({
          candidateId: id,
          userId,
          itemId: entry.itemId,
          itemType: entry.itemType,
          itemName: entry.itemName,
          albumName: entry.albumName,
          observedAt: at,
        })),
      );
    }
  };

  if (input.dryRun === true) apply();
  else inTasteCandidateTransaction((writer) => apply(writer));

  return {
    source: input.source,
    instanceId,
    userId,
    dryRun: input.dryRun === true,
    considered: input.favourites.length,
    resolved: plan.candidates.length,
    unresolved: plan.unresolved,
    candidates: plan.candidates.length,
    pending: counts.pending,
    accepted: counts.accepted,
    rejected: counts.rejected,
    ignored: counts.ignored,
    alreadySeed,
    alreadyBlocked,
    evidence,
  };
}
