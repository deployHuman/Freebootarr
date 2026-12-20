/**
 * Accepting and rejecting a taste candidate.
 *
 * Accepting a music artist also reaches `taste_artists`, while a film or series
 * records the accepted like for a future media-specific taste model to consume.
 */

import { EVENT_TYPE } from "../events/types.js";
import { appendEvent } from "../events/stream.js";
import type { MediaType } from "../domain.js";
import {
  inTasteCandidateTransaction,
  selectTasteCandidateEvidence,
  selectTasteCandidateRow,
  type TasteCandidateRow,
} from "../persist/taste-candidates.js";
import { requireTrimmedText } from "../validators.js";
import { findTasteArtist, saveTasteArtist } from "./artists.js";
import {
  TASTE_CANDIDATE_STATUS,
  TasteCandidateError,
  type TasteCandidateDecision,
  type TasteCandidateView,
} from "./candidates-model.js";
import { candidateView } from "./candidates-view.js";

function decisionView(id: number): TasteCandidateView {
  const row = selectTasteCandidateRow(id);
  if (row === undefined) throw new Error(`candidate ${id} disappeared after its decision`);
  const evidence = selectTasteCandidateEvidence([id]);
  return candidateView(row, evidence);
}

function isMusicArtist(row: TasteCandidateRow): boolean {
  return row.media_type === "music" && row.subject_kind === "artist" && row.provider === "musicbrainz";
}

export function acceptTasteCandidate(id: number, actor: string): TasteCandidateDecision | null {
  const by = requireTrimmedText(actor, "actor");
  const existing = selectTasteCandidateRow(id);
  if (existing === undefined) return null;
  if (existing.status === TASTE_CANDIDATE_STATUS.accepted) {
    return { candidate: decisionView(id), changed: false };
  }

  const label = existing.name ?? existing.subject_id;
  const musicArtist = isMusicArtist(existing);
  const saved = musicArtist ? findTasteArtist(existing.subject_id) : undefined;
  if (saved?.role === "blocked") {
    throw new TasteCandidateError(
      "blocked",
      `${label} is blocked; remove the block before seeding it`,
    );
  }

  const now = new Date().toISOString();
  const alreadySeed = saved?.role === "seed";
  inTasteCandidateTransaction((writer) => {
    if (musicArtist && !alreadySeed) {
      const result = saveTasteArtist(
        {
          role: "seed",
          mbid: existing.subject_id,
          name: existing.name,
          disambiguation: existing.disambiguation,
        },
        by,
      );
      if (!result.ok) {
        throw new TasteCandidateError(
          "blocked",
          `${label} is in the blocked list; remove it before seeding it`,
        );
      }
    }
    writer.setStatus(
      id,
      TASTE_CANDIDATE_STATUS.accepted,
      alreadySeed ? "already-seed" : null,
      now,
      by,
      now,
    );
    appendEvent({
      type: EVENT_TYPE.tasteCandidateAccepted,
      actor: by,
      at: now,
      mediaType: existing.media_type as MediaType,
      subjectKind: existing.subject_kind,
      subjectId: existing.subject_id,
      payload: {
        candidateId: id,
        source: existing.source,
        instanceId: existing.instance_id,
        provider: existing.provider,
        ...(musicArtist ? { alreadySeed } : { acceptedLike: true }),
      },
    });
  });

  return { candidate: decisionView(id), changed: true };
}

export function rejectTasteCandidate(id: number, actor: string): TasteCandidateDecision | null {
  const by = requireTrimmedText(actor, "actor");
  const existing = selectTasteCandidateRow(id);
  if (existing === undefined) return null;
  const label = existing.name ?? existing.subject_id;
  if (existing.status === TASTE_CANDIDATE_STATUS.accepted) {
    const why = isMusicArtist(existing)
      ? "is already seeded; unseed it before rejecting the candidate"
      : "is already accepted; the like is already recorded";
    throw new TasteCandidateError("accepted", `${label} ${why}`);
  }
  if (existing.status === TASTE_CANDIDATE_STATUS.rejected) {
    return { candidate: decisionView(id), changed: false };
  }

  const now = new Date().toISOString();
  inTasteCandidateTransaction((writer) => {
    writer.setStatus(id, TASTE_CANDIDATE_STATUS.rejected, null, now, by, now);
    appendEvent({
      type: EVENT_TYPE.tasteCandidateRejected,
      actor: by,
      at: now,
      mediaType: existing.media_type as MediaType,
      subjectKind: existing.subject_kind,
      subjectId: existing.subject_id,
      payload: {
        candidateId: id,
        source: existing.source,
        instanceId: existing.instance_id,
        provider: existing.provider,
      },
    });
  });

  return { candidate: decisionView(id), changed: true };
}
