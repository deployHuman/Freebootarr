/**
 * Vocabulary, inputs and views for favourite-derived taste candidates.
 *
 * The closed lists are assigned and compared through these exported constants;
 * the mapping, sync, view and decision modules import them rather than
 * repeating a status or relation literal.
 */

import type { MediaType } from "../domain.js";
import type { MediaFavourite, MediaFavouriteKind } from "../integrations/media-server.js";

export const FAVOURITE_SOURCES = ["jellyfin", "emby", "plex"] as const;
export type FavouriteSource = (typeof FAVOURITE_SOURCES)[number];

export function isFavouriteSource(value: unknown): value is FavouriteSource {
  return typeof value === "string" && (FAVOURITE_SOURCES as readonly string[]).includes(value);
}

export const TASTE_CANDIDATE_STATUSES = ["pending", "accepted", "rejected", "ignored"] as const;
export type TasteCandidateStatus = (typeof TASTE_CANDIDATE_STATUSES)[number];

export const TASTE_CANDIDATE_STATUS = {
  pending: "pending",
  accepted: "accepted",
  rejected: "rejected",
  ignored: "ignored",
} as const satisfies Readonly<Record<TasteCandidateStatus, TasteCandidateStatus>>;

export function isTasteCandidateStatus(value: unknown): value is TasteCandidateStatus {
  return (
    typeof value === "string" &&
    (TASTE_CANDIDATE_STATUSES as readonly string[]).includes(value)
  );
}

export const TASTE_CANDIDATE_SUBJECT_KINDS = ["artist", "movie", "series"] as const;
export type TasteCandidateSubjectKind = (typeof TASTE_CANDIDATE_SUBJECT_KINDS)[number];

export const TASTE_CANDIDATE_PROVIDERS = ["musicbrainz", "tmdb", "imdb", "tvdb"] as const;
export type TasteCandidateProvider = (typeof TASTE_CANDIDATE_PROVIDERS)[number];

export const TASTE_CANDIDATE_RELATIONS = [
  "new",
  "accepted",
  "in-taste",
  "blocked",
  "rejected",
  "ignored",
] as const;
export type TasteCandidateRelation = (typeof TASTE_CANDIDATE_RELATIONS)[number];

export const TASTE_CANDIDATE_RELATION = {
  new: "new",
  accepted: "accepted",
  "in-taste": "in-taste",
  blocked: "blocked",
  rejected: "rejected",
  ignored: "ignored",
} as const satisfies Readonly<Record<TasteCandidateRelation, TasteCandidateRelation>>;

export interface FavouriteEvidenceInput {
  readonly itemId: string;
  readonly itemType: MediaFavouriteKind;
  readonly itemName: string;
  readonly albumName: string | null;
}

export interface FavouriteCandidatePlan {
  readonly mediaType: MediaType;
  readonly subjectKind: TasteCandidateSubjectKind;
  readonly provider: TasteCandidateProvider;
  readonly subjectId: string;
  readonly name: string | null;
  readonly disambiguation: string | null;
  readonly evidence: readonly FavouriteEvidenceInput[];
}

export interface UnresolvedFavourite {
  readonly itemId: string;
  readonly itemType: MediaFavouriteKind;
  readonly itemName: string;
  readonly mediaType: MediaType;
  readonly artistName: string | null;
  readonly reason: "missing-mbid" | "missing-provider-id" | "various-artists";
}

export interface FavouriteCandidatePlanResult {
  readonly candidates: readonly FavouriteCandidatePlan[];
  readonly unresolved: readonly UnresolvedFavourite[];
}

export interface FavouriteSyncInput {
  readonly source: FavouriteSource;
  readonly instanceId: string;
  readonly userId: string;
  readonly favourites: readonly MediaFavourite[];
  readonly actor: string;
  readonly dryRun?: boolean;
}

export interface FavouriteSyncResult {
  readonly source: FavouriteSource;
  readonly instanceId: string;
  readonly userId: string;
  readonly dryRun: boolean;
  readonly considered: number;
  readonly resolved: number;
  readonly unresolved: readonly UnresolvedFavourite[];
  readonly candidates: number;
  readonly pending: number;
  readonly accepted: number;
  readonly rejected: number;
  readonly ignored: number;
  readonly alreadySeed: number;
  readonly alreadyBlocked: number;
  readonly evidence: number;
}

export interface TasteCandidateEvidenceView {
  readonly userId: string;
  readonly itemId: string;
  readonly itemType: string;
  readonly itemName: string;
  readonly albumName: string | null;
  readonly observedAt: string;
}

export interface TasteCandidateView {
  readonly id: number;
  readonly source: string;
  readonly instanceId: string;
  readonly mediaType: MediaType;
  readonly subjectKind: TasteCandidateSubjectKind;
  readonly provider: TasteCandidateProvider;
  readonly subjectId: string;
  /** MusicBrainz artist id for a music candidate; null for every other subject. */
  readonly mbid: string | null;
  readonly name: string | null;
  readonly disambiguation: string | null;
  readonly status: TasteCandidateStatus;
  readonly relation: TasteCandidateRelation;
  readonly reason: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly decidedAt: string | null;
  readonly decidedBy: string | null;
  readonly evidence: readonly TasteCandidateEvidenceView[];
}

export interface TasteCandidateInbox {
  readonly candidates: readonly TasteCandidateView[];
  readonly total: number;
  readonly counts: Readonly<Record<string, number>>;
  readonly relations: Readonly<Record<string, number>>;
  readonly mediaCounts: Readonly<Record<string, number>>;
}

export class TasteCandidateError extends Error {
  readonly code: "blocked" | "accepted";

  constructor(code: "blocked" | "accepted", message: string) {
    super(message);
    this.name = "TasteCandidateError";
    this.code = code;
  }
}

export interface TasteCandidateDecision {
  readonly candidate: TasteCandidateView;
  readonly changed: boolean;
}
