/**
 * The screen metadata service: the catalog's view of films and shows.
 *
 * The metadata port models identity, not a poster grid. `ProviderEntity` has a
 * name and a date; growing it with overviews, runtimes and image paths would
 * put UI fields on every provider, including the music ones that have no
 * business with them. This service keeps that boundary: it asks the TMDB
 * adapter for the raw document through the same shared client, serial throttle
 * and bounded payload cache the port uses, then maps a small screen-specific
 * shape beside it.
 *
 * Artwork is a path, never bytes. The provider returns a TMDB `poster_path`,
 * `backdrop_path` or `still_path`; the UI builds
 * `https://image.tmdb.org/t/p/{size}{path}` from its own bounded size list. No
 * image is fetched here, so the request budget stays with the provider.
 *
 * Parsing is defensive for the same reason as the adapter's: a half-filled
 * title would be stored as an undated, plotless fact. A missing optional field
 * is null (absence is a value); a payload of the wrong shape raises
 * `ProviderError("invalid-response")` and is never mapped into an empty object.
 * The API key never travels in a value or a message this module builds.
 */

export {
  ScreenMetadataService,
  createScreenMetadataService,
} from "./screen/service.js";
export {
  mapScreenCandidate,
  rankScreenCandidate,
} from "./screen/candidates.js";
export {
  mapScreenSeason,
  mapScreenSeasonsFromPayload,
} from "./screen/season.js";
export {
  mapScreenTitle,
  screenDetailsFromTitle,
} from "./screen/title.js";
export {
  screenTitleFacts,
} from "./screen/facts.js";
export type {
  ScreenCastFact,
  ScreenSeasonFact,
  ScreenTitleFacts,
} from "./screen/facts.js";
export type {
  ScreenArtwork,
  ScreenArtworkKind,
  ScreenCastMember,
  ScreenCollection,
  ScreenEpisode,
  ScreenMediaKind,
  ScreenMetadataDetails,
  ScreenMetadataServiceOptions,
  ScreenSearchCandidate,
  ScreenSearchQuery,
  ScreenSeason,
  ScreenTitle,
  ScreenTitleRating,
} from "./screen/types.js";
