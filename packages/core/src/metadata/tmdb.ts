/**
 * The direct TMDB adapter.
 *
 * TMDB is the identity source for the two subject kinds the music providers
 * cannot name: a film and a series get a stable numeric id here, while
 * MusicBrainz keeps music. The kinds are not interchangeable, so this adapter
 * refuses the music kinds outright and MusicBrainz refuses the screen ones — an
 * empty answer would be stored as a fact about a subject nobody looked up.
 *
 * The discipline is MusicBrainz's: the shared client owns the transport, one
 * serial throttle paces this instance, the payload cache is bounded in entries
 * and bytes, and a 404 is `missing` while a 429, a 401 and an outage stay
 * distinct because only one of them is worth retrying. Search results are
 * cached too: TMDB does not rank its hits, so a query has no time-varying part
 * to protect from a stale answer the way MusicBrainz's relevance score does.
 *
 * Parsing is defensive: a half-filled entity is worse than a refusal, because
 * an empty date reads as "undated" and is then stored as truth.
 *
 * The v3 API key travels as the `api_key` query parameter, which is TMDB's
 * documented v3 authentication. The shared client drops the query string from
 * every error message, and this file never puts the key in one either: the
 * messages name the path, never the URL.
 */

import {
  TMDB_PROVIDER_ID,
  type TmdbExternalSource,
  type TmdbOptions,
  type TmdbScreenDiscoverOptions,
  type TmdbScreenKind,
  type TmdbScreenList,
  type TmdbScreenListOptions,
  type TmdbTrendingWindow,
} from "./tmdb/constants.js";
import { parseEntity, parseSearchResults } from "./tmdb/parse.js";
import {
  lookupRequest,
  requireProviderId,
  requireTmdbKind,
  screenCountriesRequest,
  screenDetailsRequest,
  screenDiscoverRequest,
  screenEpisodeRequest,
  screenFindRequest,
  screenGenresRequest,
  screenListRequest,
  screenPrimaryTranslationsRequest,
  screenSearchRequest,
  screenSeasonRequest,
  screenTrendingRequest,
  searchRequest,
} from "./tmdb/query.js";
import { TmdbTransport } from "./tmdb/transport.js";
import {
  ProviderError,
  isSubjectKind,
  type MetadataProvider,
  type ProviderAlias,
  type ProviderCandidate,
  type ProviderEntity,
  type ProviderProbeResult,
  type ProviderSubject,
  type SearchQuery,
  type SubjectKind,
} from "./types.js";
import { messageOf } from "../errors.js";

export {
  DEFAULT_TMDB_BASE_URL,
  DEFAULT_TMDB_CACHE_MAX_BYTES,
  DEFAULT_TMDB_CACHE_MAX_ENTRIES,
  DEFAULT_TMDB_INCLUDES,
  DEFAULT_TMDB_LANGUAGE,
  SUPPORTED_TMDB_INCLUDES,
  TMDB_EXTERNAL_SOURCES,
  TMDB_MOVIE_LISTS,
  TMDB_PROVIDER_ID,
  TMDB_SERIES_LISTS,
  TMDB_TRENDING_WINDOWS,
  isTmdbReadAccessToken,
} from "./tmdb/constants.js";
export type {
  TmdbExternalSource,
  TmdbFetchLike,
  TmdbMovieList,
  TmdbOptions,
  TmdbScreenDiscoverOptions,
  TmdbScreenKind,
  TmdbScreenList,
  TmdbScreenListOptions,
  TmdbSeriesList,
  TmdbTrendingWindow,
} from "./tmdb/constants.js";

export class TmdbProvider implements MetadataProvider {
  readonly id = TMDB_PROVIDER_ID;

  private readonly transport: TmdbTransport;

  constructor(options: TmdbOptions) {
    this.transport = new TmdbTransport(options);
  }

  async lookup(
    subject: ProviderSubject,
    includes?: readonly string[],
  ): Promise<ProviderEntity> {
    if (subject === null || typeof subject !== "object") {
      throw new TypeError("subject must be an object");
    }
    if (subject.provider !== this.id) {
      throw new TypeError(
        `subject.provider must be "${this.id}" (got ${String(subject.provider)})`,
      );
    }
    if (!isSubjectKind(subject.kind)) {
      throw new TypeError("subject.kind is not a supported subject kind");
    }
    const kind = requireTmdbKind(subject.kind);
    const request = lookupRequest(kind, subject.providerId, includes, this.transport.language);
    const entry = await this.transport.cachedPayload(request.key, request.path, request.params);
    try {
      return parseEntity(kind, entry.payload, entry.fetchedAtMs);
    } catch (error) {
      // A cached payload that cannot be parsed must not poison later calls.
      if (ProviderError.is(error) && error.kind === "invalid-response") {
        this.transport.forget(request.key);
      }
      throw error;
    }
  }

  async search(kind: SubjectKind, query: SearchQuery): Promise<readonly ProviderCandidate[]> {
    if (!isSubjectKind(kind)) throw new TypeError("kind is not a supported subject kind");
    if (query === null || typeof query !== "object") {
      throw new TypeError("query must be an object");
    }
    const tmdbKind = requireTmdbKind(kind);
    const request = searchRequest(tmdbKind, query, this.transport.language);
    const entry = await this.transport.cachedPayload(request.key, request.path, request.params);
    return parseSearchResults(tmdbKind, entry.payload, request.limit);
  }

  async aliases(kind: SubjectKind, providerId: string): Promise<readonly ProviderAlias[]> {
    if (!isSubjectKind(kind)) throw new TypeError("kind is not a supported subject kind");
    requireTmdbKind(kind);
    requireProviderId(providerId);
    // TMDB has no alias concept. Alternate titles are regional translations of
    // the same name, not another identity, so there is nothing an alias list
    // could add without inventing an equivalence.
    return [];
  }

  /**
   * One cheap authenticated call, for the Test action beside a saved key.
   *
   * `/configuration` is the smallest v3 endpoint that needs no id and answers
   * for the key alone. It deliberately skips the payload cache — a probe must
   * report the key now, not a document cached before the key was replaced — and
   * it runs through the same serial throttle as every other request. A refusal
   * is returned as data: the caller renders it, and nothing here repeats the
   * URL or the key, only the path and the provider's own status.
   */
  async probe(): Promise<ProviderProbeResult> {
    try {
      await this.transport.fetchJson("configuration", new URLSearchParams());
      return { status: 200, reason: null };
    } catch (error) {
      if (ProviderError.is(error)) return { status: error.status, reason: error.message };
      return {
        status: null,
        reason: messageOf(error),
      };
    }
  }

  /**
   * The raw film or show document, for callers that need fields the port does
   * not model: artwork paths, runtime, overview, genres. It shares the lookup's
   * cache key and language, so a port lookup and a screen read of the same id
   * are one request, and it deliberately skips the port's entity parse: the
   * screen service maps this payload and decides what a partial document means.
   */
  async screenDetails(
    kind: TmdbScreenKind,
    providerId: string,
    includes?: readonly string[],
  ): Promise<unknown> {
    const request = screenDetailsRequest(kind, providerId, includes, this.transport.language);
    const entry = await this.transport.cachedPayload(request.key, request.path, request.params);
    return entry.payload;
  }

  /**
   * The raw search page for a film or show. It shares the port search's cache
   * key when no limit is set, because TMDB does not rank its hits: the same
   * term and language are the same answer.
   */
  async screenSearch(
    kind: TmdbScreenKind,
    term: string,
    language?: string,
    page?: number,
  ): Promise<unknown> {
    const request = screenSearchRequest(kind, term, language, page, this.transport.language);
    const entry = await this.transport.cachedPayload(request.key, request.path, request.params);
    return entry.payload;
  }

  /** TMDB's trending list for one screen kind and time window. */
  async screenTrending(
    kind: TmdbScreenKind,
    window: TmdbTrendingWindow,
    options: TmdbScreenListOptions = {},
  ): Promise<unknown> {
    const request = screenTrendingRequest(kind, window, options, this.transport.language);
    const entry = await this.transport.cachedPayload(request.key, request.path, request.params);
    return entry.payload;
  }

  /** One of TMDB's fixed movie or TV list endpoints. */
  async screenList(
    kind: TmdbScreenKind,
    list: TmdbScreenList,
    options: TmdbScreenListOptions = {},
  ): Promise<unknown> {
    const request = screenListRequest(kind, list, options, this.transport.language);
    const entry = await this.transport.cachedPayload(request.key, request.path, request.params);
    return entry.payload;
  }

  /** TMDB's filtered discover endpoint for movies or series. */
  async screenDiscover(
    kind: TmdbScreenKind,
    options: TmdbScreenDiscoverOptions = {},
  ): Promise<unknown> {
    const request = screenDiscoverRequest(kind, options, this.transport.language);
    const entry = await this.transport.cachedPayload(request.key, request.path, request.params);
    return entry.payload;
  }

  /**
   * TMDB's country list, for the settings region picker. No language parameter:
   * the response carries both the English and native names, and the picker
   * localizes labels in the browser.
   */
  async screenCountries(): Promise<unknown> {
    const request = screenCountriesRequest();
    const entry = await this.transport.cachedPayload(request.key, request.path, request.params);
    return entry.payload;
  }

  /** TMDB's officially supported translation tags, for the language picker. */
  async screenPrimaryTranslations(): Promise<unknown> {
    const request = screenPrimaryTranslationsRequest();
    const entry = await this.transport.cachedPayload(request.key, request.path, request.params);
    return entry.payload;
  }

  /** The genre list for one screen kind, for filter chips and labels. */
  async screenGenres(kind: TmdbScreenKind, language?: string): Promise<unknown> {
    const request = screenGenresRequest(kind, language, this.transport.language);
    const entry = await this.transport.cachedPayload(request.key, request.path, request.params);
    return entry.payload;
  }

  /** One season document, including its episodes and poster path. */
  async screenSeason(seriesId: string, seasonNumber: number): Promise<unknown> {
    const request = screenSeasonRequest(seriesId, seasonNumber, this.transport.language);
    const entry = await this.transport.cachedPayload(request.key, request.path, request.params);
    return entry.payload;
  }

  /** One episode document; the season document is not fetched first. */
  async screenEpisode(
    seriesId: string,
    seasonNumber: number,
    episodeNumber: number,
  ): Promise<unknown> {
    const request = screenEpisodeRequest(
      seriesId,
      seasonNumber,
      episodeNumber,
      this.transport.language,
    );
    const entry = await this.transport.cachedPayload(request.key, request.path, request.params);
    return entry.payload;
  }

  /**
   * TMDB's translation of an IMDb or TVDB id into its own film or show record.
   * It is the only bridge to those identities: neither service's API is spoken
   * here.
   */
  async screenFind(source: TmdbExternalSource, externalId: string): Promise<unknown> {
    const request = screenFindRequest(source, externalId, this.transport.language);
    const entry = await this.transport.cachedPayload(request.key, request.path, request.params);
    return entry.payload;
  }
}
