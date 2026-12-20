/**
 * TMDB query building, input validation and cache keys.
 *
 * Every request this adapter makes is described here so the facade never
 * spells a path table, parameter name or validation rule twice, and each cache
 * key stays paired with the parameters it was built from.
 */

import {
  INVALID_LANGUAGE_MESSAGE,
  INVALID_REGION_MESSAGE,
  isValidLanguageTag,
  isValidRegion,
} from "../../locales.js";
import { ProviderError, type SearchQuery, type SubjectKind } from "../types.js";
import {
  DEFAULT_TMDB_INCLUDES,
  ENTITY_PATH,
  EXTERNAL_SOURCE_PARAM,
  SEARCH_PATH,
  SUPPORTED_TMDB_INCLUDES,
  TMDB_EXTERNAL_SOURCES,
  TMDB_KINDS,
  TMDB_MOVIE_LISTS,
  TMDB_SERIES_LISTS,
  type TmdbExternalSource,
  type TmdbKind,
  type TmdbScreenDiscoverOptions,
  type TmdbScreenKind,
  type TmdbScreenList,
  type TmdbScreenListOptions,
  type TmdbTrendingWindow,
} from "./constants.js";

export interface TmdbRequest {
  readonly path: string;
  readonly key: string;
  readonly params: URLSearchParams;
}

export interface TmdbKindRequest extends TmdbRequest {
  readonly kind: TmdbKind;
}

export interface TmdbSearchRequest extends TmdbKindRequest {
  readonly limit: number | null;
}

function screenListPage(value: unknown): number {
  if (value === undefined) return 1;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 500) {
    throw new RangeError("page must be an integer between 1 and 500");
  }
  return value;
}

function screenListRegion(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new TypeError(`region ${INVALID_REGION_MESSAGE}`);
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const resolved = trimmed.toUpperCase();
  if (!isValidRegion(resolved)) throw new TypeError(`region ${INVALID_REGION_MESSAGE}`);
  return resolved;
}

function screenListLanguage(value: unknown, fallback: string): string {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`language ${INVALID_LANGUAGE_MESSAGE}`);
  }
  const trimmed = value.trim();
  if (!isValidLanguageTag(trimmed)) throw new TypeError(`language ${INVALID_LANGUAGE_MESSAGE}`);
  return trimmed;
}

function requireListForKind(kind: TmdbKind, list: unknown): TmdbScreenList {
  const known: readonly string[] = kind === "movie" ? TMDB_MOVIE_LISTS : TMDB_SERIES_LISTS;
  if (typeof list !== "string" || !known.includes(list)) {
    throw new TypeError(
      `${kind} list must be one of ${known.join(", ")}`,
    );
  }
  return list as TmdbScreenList;
}

function requireTrendingWindow(value: unknown): TmdbTrendingWindow {
  if (value === "day" || value === "week") return value;
  throw new TypeError("trending window must be day or week");
}

function discoverParam(params: URLSearchParams, key: string, value: unknown): void {
  if (value === undefined || value === null) return;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed !== "") params.set(key, trimmed);
    return;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    params.set(key, String(value));
    return;
  }
  throw new TypeError(`${key} must be a string or number`);
}

/**
 * A TMDB path takes its own numeric id; an IMDb id or a placeholder is a caller
 * bug, not an absent film, so it is refused before a request is made.
 */
export function requireProviderId(value: unknown): string {
  if (typeof value !== "string" || !/^[1-9]\d{0,17}$/.test(value.trim())) {
    throw new TypeError("a TMDB providerId is the numeric TMDB id");
  }
  return value.trim();
}

export function requireTmdbKind(kind: SubjectKind): TmdbKind {
  const found = TMDB_KINDS.find((candidate) => candidate === kind);
  if (found === undefined) {
    throw new ProviderError(
      "unsupported",
      `TMDB does not serve ${kind} identities; music subjects come from a provider like MusicBrainz`,
    );
  }
  return found;
}

function requireScreenKind(kind: unknown): TmdbScreenKind {
  const found = TMDB_KINDS.find((candidate) => candidate === kind);
  if (found === undefined) throw new TypeError('a TMDB screen kind is "movie" or "series"');
  return found;
}

/** Season and episode numbers are non-negative integers, never a TMDB id. */
function requireWholeNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new TypeError(`${label} must be a non-negative integer`);
  }
  return value;
}

function requireExternalSource(source: unknown): TmdbExternalSource {
  const found = TMDB_EXTERNAL_SOURCES.find((candidate) => candidate === source);
  if (found === undefined) {
    throw new TypeError('a TMDB external source is "tvdb" or "imdb"');
  }
  return found;
}

function requireExternalId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError("an external id must be a non-empty string");
  }
  return value.trim();
}

function resolveIncludes(includes?: readonly string[]): readonly string[] {
  if (includes === undefined) return DEFAULT_TMDB_INCLUDES;
  return [...new Set(includes.map((include) => {
    if (typeof include !== "string" || include.trim() === "") {
      throw new TypeError("a TMDB include must be a non-empty string");
    }
    if (!SUPPORTED_TMDB_INCLUDES.has(include)) {
      throw new TypeError(
        `TMDB does not model the include "${include}" yet (supported: ${[
          ...SUPPORTED_TMDB_INCLUDES,
        ].join(", ")})`,
      );
    }
    return include;
  }))];
}

/**
 * The search term: the entity's own name leads, exactly as the title clause
 * leads a MusicBrainz search. `artist` is accepted because the port's query
 * carries it, but TMDB has one free-text field and a second term is not another
 * field it indexes.
 */
function searchTerm(query: SearchQuery): string {
  for (const candidate of [query.title, query.artist]) {
    if (candidate === undefined) continue;
    if (typeof candidate !== "string" || candidate.trim() === "") {
      throw new TypeError("title and artist must be non-empty strings when given");
    }
    return candidate.trim();
  }
  throw new TypeError("a TMDB search needs a title or an artist term");
}

/**
 * TMDB pages its results twenty at a time; the port's `limit` is a promise
 * about the response, so a smaller limit trims the first page and a larger one
 * is not followed into a second page.
 */
function normaliseLimit(value: unknown): number | null {
  if (value === undefined) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 100) {
    throw new RangeError("limit must be an integer between 1 and 100");
  }
  return value;
}

function cacheKey(parts: readonly unknown[]): string {
  return JSON.stringify(parts);
}

function lookupParams(language: string, includes: readonly string[]): URLSearchParams {
  const params = new URLSearchParams();
  params.set("language", language);
  if (includes.length > 0) params.set("append_to_response", [...includes].sort().join(","));
  return params;
}

export function lookupRequest(
  kind: TmdbKind,
  providerId: unknown,
  includes: readonly string[] | undefined,
  language: string,
): TmdbKindRequest {
  const id = requireProviderId(providerId);
  const resolvedIncludes = resolveIncludes(includes);
  return {
    kind,
    path: `${ENTITY_PATH[kind]}/${encodeURIComponent(id)}`,
    key: cacheKey(["lookup", kind, id, [...resolvedIncludes].sort(), language]),
    params: lookupParams(language, resolvedIncludes),
  };
}

export function screenDetailsRequest(
  kind: unknown,
  providerId: unknown,
  includes: readonly string[] | undefined,
  language: string,
): TmdbKindRequest {
  const tmdbKind = requireScreenKind(kind);
  return lookupRequest(tmdbKind, providerId, includes, language);
}

export function searchRequest(
  kind: TmdbKind,
  query: SearchQuery,
  language: string,
): TmdbSearchRequest {
  const term = searchTerm(query);
  const limit = normaliseLimit(query.limit);
  const params = new URLSearchParams();
  params.set("query", term);
  params.set("language", language);
  params.set("page", "1");
  return {
    kind,
    limit,
    path: SEARCH_PATH[kind],
    key: cacheKey(["search", kind, term, limit, language]),
    params,
  };
}

export function screenSearchRequest(
  kind: unknown,
  term: string,
  language: string | undefined,
  page: number | undefined,
  fallbackLanguage: string,
): TmdbKindRequest {
  const tmdbKind = requireScreenKind(kind);
  if (typeof term !== "string" || term.trim() === "") {
    throw new TypeError("a TMDB screen search needs a non-empty title");
  }
  const query = term.trim();
  const resolvedLanguage = screenListLanguage(language, fallbackLanguage);
  const pageNo = screenListPage(page);
  const params = new URLSearchParams();
  params.set("query", query);
  params.set("language", resolvedLanguage);
  params.set("page", String(pageNo));
  return {
    kind: tmdbKind,
    path: SEARCH_PATH[tmdbKind],
    key: cacheKey(["search", tmdbKind, query, null, resolvedLanguage, pageNo]),
    params,
  };
}

export function screenTrendingRequest(
  kind: unknown,
  window: TmdbTrendingWindow,
  options: TmdbScreenListOptions,
  fallbackLanguage: string,
): TmdbKindRequest {
  const tmdbKind = requireScreenKind(kind);
  const resolvedWindow = requireTrendingWindow(window);
  const page = screenListPage(options.page);
  const language = screenListLanguage(options.language, fallbackLanguage);
  const path = `trending/${tmdbKind === "movie" ? "movie" : "tv"}/${resolvedWindow}`;
  const params = new URLSearchParams();
  params.set("language", language);
  params.set("page", String(page));
  return {
    kind: tmdbKind,
    path,
    key: cacheKey(["screen-trending", tmdbKind, resolvedWindow, page, language]),
    params,
  };
}

export function screenListRequest(
  kind: unknown,
  list: TmdbScreenList,
  options: TmdbScreenListOptions,
  fallbackLanguage: string,
): TmdbKindRequest {
  const tmdbKind = requireScreenKind(kind);
  const resolvedList = requireListForKind(tmdbKind, list);
  const page = screenListPage(options.page);
  const language = screenListLanguage(options.language, fallbackLanguage);
  const region = screenListRegion(options.region);
  const path = `${ENTITY_PATH[tmdbKind]}/${resolvedList}`;
  const params = new URLSearchParams();
  params.set("language", language);
  params.set("page", String(page));
  if (region !== null) {
    if (tmdbKind === "movie" && (resolvedList === "now_playing" || resolvedList === "upcoming")) {
      params.set("region", region);
    } else if (tmdbKind === "series" && (resolvedList === "airing_today" || resolvedList === "on_the_air")) {
      params.set("region", region);
    }
  }
  return {
    kind: tmdbKind,
    path,
    key: cacheKey(["screen-list", tmdbKind, resolvedList, page, region, language]),
    params,
  };
}

export function screenDiscoverRequest(
  kind: unknown,
  options: TmdbScreenDiscoverOptions,
  fallbackLanguage: string,
): TmdbKindRequest {
  const tmdbKind = requireScreenKind(kind);
  const page = screenListPage(options.page);
  const language = screenListLanguage(options.language, fallbackLanguage);
  const region = screenListRegion(options.region);
  const params = new URLSearchParams();
  params.set("language", language);
  params.set("page", String(page));
  params.set("include_adult", "false");
  params.set("sort_by", options.sortBy?.trim() || "popularity.desc");
  if (region !== null) params.set("region", region);
  discoverParam(params, "with_genres", options.withGenres);
  discoverParam(params, "without_genres", options.withoutGenres);
  discoverParam(params, "with_original_language", options.withOriginalLanguage);
  if (tmdbKind === "movie") {
    discoverParam(params, "primary_release_date.gte", options.primaryReleaseDateGte);
    discoverParam(params, "primary_release_date.lte", options.primaryReleaseDateLte);
  } else {
    discoverParam(params, "first_air_date.gte", options.firstAirDateGte);
    discoverParam(params, "first_air_date.lte", options.firstAirDateLte);
  }
  discoverParam(params, "vote_count.gte", options.voteCountGte);
  discoverParam(params, "vote_average.gte", options.voteAverageGte);
  const path = `discover/${tmdbKind === "movie" ? "movie" : "tv"}`;
  return {
    kind: tmdbKind,
    path,
    key: cacheKey([
      "screen-discover",
      tmdbKind,
      [...params.entries()].sort(([left], [right]) => left.localeCompare(right)),
    ]),
    params,
  };
}

export function screenCountriesRequest(): TmdbRequest {
  return {
    path: "configuration/countries",
    key: cacheKey(["screen-countries"]),
    params: new URLSearchParams(),
  };
}

export function screenPrimaryTranslationsRequest(): TmdbRequest {
  return {
    path: "configuration/primary_translations",
    key: cacheKey(["screen-primary-translations"]),
    params: new URLSearchParams(),
  };
}

export function screenGenresRequest(
  kind: unknown,
  language: string | undefined,
  fallbackLanguage: string,
): TmdbKindRequest {
  const tmdbKind = requireScreenKind(kind);
  const resolvedLanguage = screenListLanguage(language, fallbackLanguage);
  const path = `genre/${tmdbKind === "movie" ? "movie" : "tv"}/list`;
  const params = new URLSearchParams();
  params.set("language", resolvedLanguage);
  return {
    kind: tmdbKind,
    path,
    key: cacheKey(["screen-genres", tmdbKind, resolvedLanguage]),
    params,
  };
}

export function screenSeasonRequest(
  seriesId: string,
  seasonNumber: number,
  language: string,
): TmdbRequest {
  const id = requireProviderId(seriesId);
  const season = requireWholeNumber(seasonNumber, "seasonNumber");
  const path = `tv/${encodeURIComponent(id)}/season/${season}`;
  const params = new URLSearchParams();
  params.set("language", language);
  return {
    path,
    key: cacheKey(["screen-season", id, season, language]),
    params,
  };
}

export function screenEpisodeRequest(
  seriesId: string,
  seasonNumber: number,
  episodeNumber: number,
  language: string,
): TmdbRequest {
  const id = requireProviderId(seriesId);
  const season = requireWholeNumber(seasonNumber, "seasonNumber");
  const episode = requireWholeNumber(episodeNumber, "episodeNumber");
  const path = `tv/${encodeURIComponent(id)}/season/${season}/episode/${episode}`;
  const params = new URLSearchParams();
  params.set("language", language);
  return {
    path,
    key: cacheKey(["screen-episode", id, season, episode, language]),
    params,
  };
}

export function screenFindRequest(
  source: TmdbExternalSource,
  externalId: string,
  language: string,
): TmdbRequest {
  const resolved = requireExternalSource(source);
  const id = requireExternalId(externalId);
  const path = `find/${encodeURIComponent(id)}`;
  const params = new URLSearchParams();
  params.set("external_source", EXTERNAL_SOURCE_PARAM[resolved]);
  params.set("language", language);
  return {
    path,
    key: cacheKey(["screen-find", resolved, id, language]),
    params,
  };
}
