/**
 * The TMDB adapter's constants, options contract and payload field tables.
 *
 * Kept apart from the provider facade so parsing, query building and transport
 * share one home for the kind tables, paths, field names and include
 * vocabulary.
 */

import type { Logger } from "../../logs/logger.js";
import { DEFAULT_LANGUAGE_TAG } from "../../locales.js";
import { DEFAULT_PAYLOAD_CACHE_MAX_ENTRIES } from "../cache.js";

export const TMDB_PROVIDER_ID = "tmdb";
export const DEFAULT_TMDB_BASE_URL = "https://api.themoviedb.org/3";
export const DEFAULT_TMDB_LANGUAGE = DEFAULT_LANGUAGE_TAG;
export const DEFAULT_TMDB_CACHE_MAX_ENTRIES = DEFAULT_PAYLOAD_CACHE_MAX_ENTRIES;
/**
 * Smaller than MusicBrainz's budget because the payloads are: one film or
 * series document is a few kilobytes, where a MusicBrainz release with media,
 * recordings and relations can be a megabyte. The entry count is the backstop
 * for many tiny documents, the byte budget the real ceiling.
 */
export const DEFAULT_TMDB_CACHE_MAX_BYTES = 16 * 1024 * 1024;

/**
 * TMDB's only include mechanism is `append_to_response`. These appends are
 * carried in `raw` and deliberately not mapped: the payload is kept so a later
 * group can model credits or external ids without a second request shape, but
 * nothing here pretends to understand them yet. An unknown name is refused, so
 * a typo fails at the call site instead of silently travelling to the API.
 */
export const SUPPORTED_TMDB_INCLUDES: ReadonlySet<string> = new Set([
  "credits",
  "external_ids",
  "images",
  "keywords",
  "release_dates",
  "content_ratings",
  "recommendations",
  "videos",
]);

export const DEFAULT_TMDB_INCLUDES: readonly string[] = [];

export type TmdbFetchLike = typeof globalThis.fetch;

/**
 * A TMDb v4 Read Access Token, recognisable by its JWT shape.
 *
 * TMDb accepts two credentials: the 32-character v3 key as `?api_key=`, and the
 * v4 read token as an `Authorization: Bearer` header. An operator is told by
 * TMDb which one their account page shows, and pasting either must work, so the
 * shape decides the transport rather than a second field.
 */
export function isTmdbReadAccessToken(value: string): boolean {
  return /^eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value.trim());
}

export interface TmdbOptions {
  /**
   * The v3 API key, used as `?api_key=`. Exactly one of `apiKey` and
   * `readAccessToken` is required: TMDB answers 401 without a credential, so a
   * missing one is a configuration mistake the constructor refuses by name.
   */
  readonly apiKey?: string;
  /** The v4 Read Access Token, used as `Authorization: Bearer`. */
  readonly readAccessToken?: string;
  readonly baseUrl?: string;
  /** Metadata language; TMDB's own default is "en-US". */
  readonly language?: string;
  /** Injected transport. Tests pass a fake; production uses the shared fetch. */
  readonly fetch?: TmdbFetchLike;
  /** Freshness of a cached payload; defaults to `CONFIG.provider.cacheTtlMs`. */
  readonly cacheTtlMs?: number;
  readonly cacheMaxEntries?: number;
  /** Byte budget for the payload cache; a payload larger than this is not kept. */
  readonly cacheMaxBytes?: number;
  /** Serial spacing for this instance; defaults to `CONFIG.provider.requestIntervalMs`. */
  readonly requestIntervalMs?: number;
  /** Clock for `fetchedAt` and cache expiry; injected so tests never wait. */
  readonly now?: () => number;
  readonly logger?: Logger;
  /** Defaults to `CONFIG.provider.requestTimeoutMs`, a read a person may be waiting on. */
  readonly timeoutMs?: number;
}

/** The screen kinds this provider holds; TMDB has no music endpoints we use. */
export const TMDB_KINDS = ["movie", "series"] as const;
export type TmdbKind = (typeof TMDB_KINDS)[number];

/**
 * The screen service asks for raw documents, so it needs the same two kinds in
 * its own vocabulary. It is the same union; the alias exists so a caller can
 * name it without reaching into the adapter's private type.
 */
export type TmdbScreenKind = TmdbKind;

export const TMDB_TRENDING_WINDOWS = ["day", "week"] as const;
export type TmdbTrendingWindow = (typeof TMDB_TRENDING_WINDOWS)[number];

export const TMDB_MOVIE_LISTS = ["now_playing", "popular", "top_rated", "upcoming"] as const;
export const TMDB_SERIES_LISTS = ["airing_today", "on_the_air", "popular", "top_rated"] as const;
export type TmdbMovieList = (typeof TMDB_MOVIE_LISTS)[number];
export type TmdbSeriesList = (typeof TMDB_SERIES_LISTS)[number];
export type TmdbScreenList = TmdbMovieList | TmdbSeriesList;

export interface TmdbScreenListOptions {
  readonly page?: number;
  readonly region?: string;
  readonly language?: string;
}

export interface TmdbScreenDiscoverOptions extends TmdbScreenListOptions {
  readonly sortBy?: string;
  readonly withGenres?: string;
  readonly withoutGenres?: string;
  readonly withOriginalLanguage?: string;
  readonly primaryReleaseDateGte?: string;
  readonly primaryReleaseDateLte?: string;
  readonly firstAirDateGte?: string;
  readonly firstAirDateLte?: string;
  readonly voteCountGte?: number;
  readonly voteAverageGte?: number;
}

/**
 * The external identities TMDB can resolve to a screen subject. TVDB is a
 * lookup bridge, not a second adapter: we ask TMDB to translate an id it
 * already indexes, and never speak TVDB's own protocol.
 */
export const TMDB_EXTERNAL_SOURCES = ["tvdb", "imdb"] as const;
export type TmdbExternalSource = (typeof TMDB_EXTERNAL_SOURCES)[number];

export const EXTERNAL_SOURCE_PARAM: Readonly<Record<TmdbExternalSource, string>> = {
  tvdb: "tvdb_id",
  imdb: "imdb_id",
};

export const ENTITY_PATH: Readonly<Record<TmdbKind, string>> = {
  movie: "movie",
  series: "tv",
};

export const SEARCH_PATH: Readonly<Record<TmdbKind, string>> = {
  movie: "search/movie",
  series: "search/tv",
};

export const TITLE_FIELD: Readonly<Record<TmdbKind, string>> = {
  movie: "title",
  series: "name",
};

export const ORIGINAL_TITLE_FIELD: Readonly<Record<TmdbKind, string>> = {
  movie: "original_title",
  series: "original_name",
};

/** A film's release date; a show's first air date. Neither has another. */
export const DATE_FIELD: Readonly<Record<TmdbKind, string>> = {
  movie: "release_date",
  series: "first_air_date",
};

/** TMDB's own words, kept verbatim because they are not our vocabulary. */
export const PRIMARY_TYPE: Readonly<Record<TmdbKind, string>> = {
  movie: "movie",
  series: "tv",
};
