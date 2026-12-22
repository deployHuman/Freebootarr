/**
 * Search queries derived from a wanted item.
 *
 * The query shape is the indexer request; the matcher still decides which
 * releases cover it. Text fallbacks exist because some trackers ignore
 * Torznab's structured season/episode parameters.
 */

import {
  type MovieSearchRequest,
  type MusicSearchRequest,
  type SearchRequest,
  type TvSearchRequest,
} from "../indexers/index.js";
import { mediaIndexerCategories } from "../media/index.js";
import type { Settings } from "../settings/specs.js";
import { foldKey } from "../text/index.js";
import {
  MEDIA_CATEGORY_ROOT,
  movieSearchQueryOf,
  musicSearchQueryOf,
  tvSearchQueryOf,
  type MovieWantedQuery,
  type MusicWantedQuery,
  type TvWantedQuery,
} from "./acquire-match.js";
import type { WantedItem } from "./types.js";

export type WantedAcquireQuery =
  | { readonly kind: "music"; readonly query: MusicWantedQuery }
  | { readonly kind: "movie"; readonly query: MovieWantedQuery }
  | { readonly kind: "tv"; readonly query: TvWantedQuery };

function musicSearchRequestOf(query: MusicWantedQuery, settings: Settings): MusicSearchRequest {
  const configured = mediaIndexerCategories("music", settings);
  const categories = configured.length > 0 ? [...configured] : [MEDIA_CATEGORY_ROOT.music];
  return {
    kind: "music",
    query: query.query,
    categories,
    limit: settings.acquisition.auto.search_limit,
  };
}

function movieSearchRequestOf(query: MovieWantedQuery, settings: Settings): MovieSearchRequest {
  const configured = mediaIndexerCategories("movie", settings);
  return {
    kind: "movie",
    query: query.query,
    ...(query.year === null ? {} : { year: query.year }),
    ...(query.tmdbId === undefined ? {} : { tmdbId: query.tmdbId }),
    ...(query.imdbId === undefined ? {} : { imdbId: query.imdbId }),
    ...(configured.length > 0 ? { categories: [...configured] } : {}),
    limit: settings.acquisition.auto.search_limit,
  };
}

function tvSearchRequestOf(query: TvWantedQuery, settings: Settings): TvSearchRequest {
  const configured = mediaIndexerCategories("tv", settings);
  // A TV search names one episode at most; a season pack asks by season alone
  // and the candidate matcher decides which releases cover it.
  const singleEpisode = query.episodes.length === 1 ? query.episodes[0] : undefined;
  return {
    kind: "tv",
    query: query.query,
    ...(query.season === null ? {} : { season: query.season }),
    ...(singleEpisode === undefined ? {} : { episode: singleEpisode }),
    ...(query.absolute === null ? {} : { absolute: query.absolute }),
    ...(configured.length > 0 ? { categories: [...configured] } : {}),
    limit: settings.acquisition.auto.search_limit,
  };
}

function alternativeTitleOf(wanted: WantedItem, displayTitle: string): string | undefined {
  const original = wanted.originalTitle?.trim() ?? "";
  if (original === "") return undefined;
  return foldKey(original) === foldKey(displayTitle) ? undefined : original;
}

export function wantedAcquireQueryOf(wanted: WantedItem): WantedAcquireQuery | null {
  if (wanted.mediaType === "music") {
    const query = musicSearchQueryOf(wanted.subjectName);
    return query === null ? null : { kind: "music", query };
  }
  if (wanted.mediaType === "movie") {
    const query = movieSearchQueryOf(wanted.subjectName, wanted.subjectId);
    if (query === null) return null;
    const alternativeTitle = alternativeTitleOf(wanted, query.title);
    return {
      kind: "movie",
      query: alternativeTitle === undefined ? query : { ...query, alternativeTitle },
    };
  }
  if (wanted.mediaType === "tv") {
    const query = tvSearchQueryOf(wanted.subjectName, wanted.subjectId);
    if (query === null) return null;
    const alternativeTitle = alternativeTitleOf(wanted, query.seriesTitle);
    return {
      kind: "tv",
      query: alternativeTitle === undefined ? query : { ...query, alternativeTitle },
    };
  }
  return null;
}

export function wantedAcquireSearchRequestOf(
  query: WantedAcquireQuery,
  settings: Settings,
): SearchRequest {
  return query.kind === "music"
    ? musicSearchRequestOf(query.query, settings)
    : query.kind === "tv"
      ? tvSearchRequestOf(query.query, settings)
      : movieSearchRequestOf(query.query, settings);
}

/**
 * A TV search that names the season or episode in the free-text term.
 *
 * Some trackers ignore Torznab's `season`/`ep` parameters and answer the
 * series title alone with their recent feed, so an older season pack never
 * appears in the result window. The marker in `q` reaches the tracker's text
 * index; the matcher still decides what the release covers.
 */
export function wantedAcquireTextFallbackRequestOf(
  query: WantedAcquireQuery,
  settings: Settings,
): SearchRequest | null {
  if (query.kind !== "tv") return null;
  const tv = query.query;
  if (tv.season === null || tv.episodes.length > 1) return null;
  const marker =
    tv.episodes.length === 1
      ? `S${tv.season}E${String(tv.episodes[0]).padStart(2, "0")}`
      : `S${tv.season}`;
  const base = tvSearchRequestOf(tv, settings);
  const text = `${tv.seriesTitle} ${marker}`.trim();
  if (text.toLowerCase() === (base.query ?? "").toLowerCase()) return null;
  return { ...base, query: text };
}

function queryWithTitle(query: WantedAcquireQuery, title: string): WantedAcquireQuery | null {
  if (query.kind === "movie") {
    const { alternativeTitle: _alternative, ...rest } = query.query;
    return { kind: "movie", query: { ...rest, title, query: title } };
  }
  if (query.kind === "tv") {
    const { alternativeTitle: _alternative, ...rest } = query.query;
    return { kind: "tv", query: { ...rest, seriesTitle: title, query: title } };
  }
  return null;
}

export interface WantedAcquireFallback {
  readonly query: WantedAcquireQuery;
  readonly request: SearchRequest;
}

/**
 * Additional searches for one query, in order: the TV text-marker variant,
 * then the original-title variant when the display title is localized (and
 * its own text-marker variant). Callers run these only after the primary
 * search produced no approved candidate.
 */
export function wantedAcquireFallbacksOf(
  query: WantedAcquireQuery,
  settings: Settings,
): readonly WantedAcquireFallback[] {
  const fallbacks: WantedAcquireFallback[] = [];
  const text = wantedAcquireTextFallbackRequestOf(query, settings);
  if (text !== null) fallbacks.push({ query, request: text });
  const alternativeTitle =
    query.kind === "music" ? undefined : query.query.alternativeTitle;
  if (alternativeTitle !== undefined) {
    const alternate = queryWithTitle(query, alternativeTitle);
    if (alternate !== null) {
      fallbacks.push({
        query: alternate,
        request: wantedAcquireSearchRequestOf(alternate, settings),
      });
      const alternateText = wantedAcquireTextFallbackRequestOf(alternate, settings);
      if (alternateText !== null) {
        fallbacks.push({ query: alternate, request: alternateText });
      }
    }
  }
  return fallbacks;
}
