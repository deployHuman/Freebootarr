/**
 * Favourite-derived taste candidates.
 *
 * The media server already knows which tracks, albums, artists, films and
 * series a person hearted. This module turns those facts into *suggestions*:
 * one candidate per subject, with the items that produced it. It never writes
 * a taste itself. The person accepts or rejects a candidate; accepting a music
 * artist also reaches `taste_artists`, while a film or series records the
 * accepted like for a future media-specific taste model to consume.
 *
 * The mapping is deliberately conservative:
 *
 * - A track points at its album artist; a compilation's "Various Artists" is
 *   not an artist to seed, so the track artist is used instead.
 * - An album points at its album artist; an artist favourite points at itself.
 * - A movie is identified by TMDb and then IMDb; a series by TMDb, TVDB and then
 *   IMDb. Which provider names a subject is decided here, not in the adapter.
 * - A missing provider id is an unresolved observation, not a name guess. The
 *   inbox can show the name and ask for a manual resolve, but a name is not
 *   identity.
 *
 * Sync is idempotent. A repeated read refreshes the evidence and the display
 * facts; it does not create a second candidate. A rejection survives a later
 * sync, because the person's decision outranks a repeated observation.
 */

export {
  FAVOURITE_SOURCES,
  TASTE_CANDIDATE_PROVIDERS,
  TASTE_CANDIDATE_RELATIONS,
  TASTE_CANDIDATE_RELATION,
  TASTE_CANDIDATE_STATUS,
  TASTE_CANDIDATE_STATUSES,
  TASTE_CANDIDATE_SUBJECT_KINDS,
  TasteCandidateError,
  isFavouriteSource,
  isTasteCandidateStatus,
} from "./candidates-model.js";
export type {
  FavouriteCandidatePlan,
  FavouriteCandidatePlanResult,
  FavouriteEvidenceInput,
  FavouriteSource,
  FavouriteSyncInput,
  FavouriteSyncResult,
  TasteCandidateDecision,
  TasteCandidateEvidenceView,
  TasteCandidateInbox,
  TasteCandidateProvider,
  TasteCandidateRelation,
  TasteCandidateStatus,
  TasteCandidateSubjectKind,
  TasteCandidateView,
  UnresolvedFavourite,
} from "./candidates-model.js";
export { planFavouriteCandidates } from "./candidates-mapping.js";
export { syncFavouriteCandidates } from "./candidates-sync.js";
export { listTasteCandidateInbox } from "./candidates-view.js";
export { acceptTasteCandidate, rejectTasteCandidate } from "./candidates-decide.js";
