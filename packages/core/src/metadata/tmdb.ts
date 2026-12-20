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

import { stripTrailingSlash } from "../text/values.js";
import { CONFIG } from "../config/index.js";
import { createHttpClient, HttpError, type HttpClient } from "../http/index.js";
import type { Logger } from "../logs/logger.js";
import { loggerFor } from "../logs/root.js";
import { DEFAULT_PAYLOAD_CACHE_MAX_ENTRIES, PayloadCache } from "./cache.js";
import { parseProviderDate } from "./dates.js";
import {
  ProviderError,
  invalidResponse,
  optionalStringField,
  requiredStringField,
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
import { SerialThrottle } from "./throttle.js";
import { isRecord } from "../json.js";
import {
  DEFAULT_LANGUAGE_TAG,
  INVALID_LANGUAGE_MESSAGE,
  INVALID_REGION_MESSAGE,
  isValidLanguageTag,
  isValidRegion,
} from "../locales.js";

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
const TMDB_KINDS = ["movie", "series"] as const;
type TmdbKind = (typeof TMDB_KINDS)[number];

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
 * The external identities TMDB can resolve to a screen subject. TVDB is a
 * lookup bridge, not a second adapter: we ask TMDB to translate an id it
 * already indexes, and never speak TVDB's own protocol.
 */
export const TMDB_EXTERNAL_SOURCES = ["tvdb", "imdb"] as const;
export type TmdbExternalSource = (typeof TMDB_EXTERNAL_SOURCES)[number];

const EXTERNAL_SOURCE_PARAM: Readonly<Record<TmdbExternalSource, string>> = {
  tvdb: "tvdb_id",
  imdb: "imdb_id",
};

const ENTITY_PATH: Readonly<Record<TmdbKind, string>> = {
  movie: "movie",
  series: "tv",
};

const SEARCH_PATH: Readonly<Record<TmdbKind, string>> = {
  movie: "search/movie",
  series: "search/tv",
};

const TITLE_FIELD: Readonly<Record<TmdbKind, string>> = {
  movie: "title",
  series: "name",
};

const ORIGINAL_TITLE_FIELD: Readonly<Record<TmdbKind, string>> = {
  movie: "original_title",
  series: "original_name",
};

/** A film's release date; a show's first air date. Neither has another. */
const DATE_FIELD: Readonly<Record<TmdbKind, string>> = {
  movie: "release_date",
  series: "first_air_date",
};

/** TMDB's own words, kept verbatim because they are not our vocabulary. */
const PRIMARY_TYPE: Readonly<Record<TmdbKind, string>> = {
  movie: "movie",
  series: "tv",
};

type JsonRecord = Record<string, unknown>;

/** TMDB ids are numbers in the payload and strings everywhere in the port. */
function requiredId(record: JsonRecord): string {
  const value = record.id;
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  throw invalidResponse("id must be a positive integer");
}

/**
 * A TMDB path takes its own numeric id; an IMDb id or a placeholder is a caller
 * bug, not an absent film, so it is refused before a request is made.
 */
function requireProviderId(value: unknown): string {
  if (typeof value !== "string" || !/^[1-9]\d{0,17}$/.test(value.trim())) {
    throw new TypeError("a TMDB providerId is the numeric TMDB id");
  }
  return value.trim();
}

function requireTmdbKind(kind: SubjectKind): TmdbKind {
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

function parseCandidate(kind: TmdbKind, entry: JsonRecord): ProviderCandidate {
  const providerId = requiredId(entry);
  const name = requiredStringField(entry, TITLE_FIELD[kind]);
  const original = optionalStringField(entry, ORIGINAL_TITLE_FIELD[kind]);
  return {
    provider: TMDB_PROVIDER_ID,
    providerId,
    kind,
    name,
    sortName: original,
    // The original title is disambiguating only when it differs; "The Matrix"
    // beside "The Matrix" is noise the caller would have to filter.
    disambiguation: original !== null && original !== name ? original : null,
    // TMDB returns a popularity vote, not a query relevance score, and the
    // confidence contract is a normalised score. Null is the honest answer.
    score: null,
    confidence: null,
    artist: null,
    date: parseProviderDate(entry[DATE_FIELD[kind]], DATE_FIELD[kind]),
    primaryType: PRIMARY_TYPE[kind],
    secondaryTypes: [],
    // TMDB candidates match on the title the caller typed: an original-title
    // search is not an alias search, so there is nothing to explain.
    matchedAlias: null,
    // The artist facts have no TMDB equivalent; the port keeps one candidate
    // shape and an explicit null is the honest answer here.
    country: null,
    area: null,
    beginArea: null,
    lifeSpan: null,
    gender: null,
    tags: [],
  };
}

function parseEntity(kind: TmdbKind, payload: unknown, fetchedAtMs: number): ProviderEntity {
  if (!isRecord(payload)) throw invalidResponse("response must be a JSON object");

  const id = requiredId(payload);
  const name = requiredStringField(payload, TITLE_FIELD[kind]);
  const original = optionalStringField(payload, ORIGINAL_TITLE_FIELD[kind]);
  const base = {
    provider: TMDB_PROVIDER_ID,
    id,
    name,
    sortName: original,
    disambiguation: original !== null && original !== name ? original : null,
    providerIds: { [TMDB_PROVIDER_ID]: id } as Readonly<Record<string, string>>,
    fetchedAt: new Date(fetchedAtMs).toISOString(),
    score: null,
    confidence: null,
    raw: payload,
    title: name,
    date: parseProviderDate(payload[DATE_FIELD[kind]], DATE_FIELD[kind]),
    primaryType: PRIMARY_TYPE[kind],
    // A cast list is not the port's music credit model; the payload is in
    // `raw`, and an empty list is honest where a guessed role would not be.
    credits: [] as const,
  };

  return kind === "movie" ? { ...base, kind: "movie" } : { ...base, kind: "series" };
}

type TmdbAuth = { readonly kind: "key"; readonly value: string } | { readonly kind: "token"; readonly value: string };

export class TmdbProvider implements MetadataProvider {
  readonly id = TMDB_PROVIDER_ID;

  private readonly auth: TmdbAuth;
  private readonly baseUrl: string;
  private readonly language: string;
  private readonly throttle: SerialThrottle;
  private readonly now: () => number;
  private readonly logger: Logger;
  private readonly http: HttpClient;
  private readonly cache: PayloadCache;

  constructor(options: TmdbOptions) {
    const apiKey = typeof options?.apiKey === "string" ? options.apiKey.trim() : "";
    const readAccessToken =
      typeof options?.readAccessToken === "string" ? options.readAccessToken.trim() : "";
    if (apiKey === "" && readAccessToken === "") {
      throw new TypeError(
        "A TMDB credential is required: set apiKey to a v3 key or readAccessToken to a v4 Read Access Token from the account's API settings.",
      );
    }
    if (apiKey !== "" && readAccessToken !== "") {
      throw new TypeError("Set either a TMDB v3 apiKey or a readAccessToken, never both");
    }
    const auth: TmdbAuth =
      apiKey !== ""
        ? { kind: "key", value: apiKey }
        : { kind: "token", value: readAccessToken };

    const baseUrl = stripTrailingSlash((options.baseUrl ?? DEFAULT_TMDB_BASE_URL));
    if (baseUrl === "") throw new TypeError("baseUrl must be a non-empty URL");
    let parsedBaseUrl: URL;
    try {
      parsedBaseUrl = new URL(baseUrl);
    } catch {
      throw new TypeError(`baseUrl must be an absolute URL (got "${baseUrl}")`);
    }
    if (parsedBaseUrl.protocol !== "http:" && parsedBaseUrl.protocol !== "https:") {
      throw new TypeError("baseUrl must use http or https");
    }

    const language = (options.language ?? DEFAULT_TMDB_LANGUAGE).trim();
    if (!isValidLanguageTag(language)) throw new TypeError(`language ${INVALID_LANGUAGE_MESSAGE}`);

    const cacheTtlMs = options.cacheTtlMs ?? CONFIG.provider.cacheTtlMs.default;
    if (!Number.isFinite(cacheTtlMs) || cacheTtlMs < 0) {
      throw new RangeError("cacheTtlMs must be a non-negative finite number");
    }
    const cacheMaxEntries = options.cacheMaxEntries ?? DEFAULT_TMDB_CACHE_MAX_ENTRIES;
    if (!Number.isInteger(cacheMaxEntries) || cacheMaxEntries < 1) {
      throw new RangeError("cacheMaxEntries must be a positive integer");
    }
    const cacheMaxBytes = options.cacheMaxBytes ?? DEFAULT_TMDB_CACHE_MAX_BYTES;
    if (!Number.isFinite(cacheMaxBytes) || cacheMaxBytes < 1) {
      throw new RangeError("cacheMaxBytes must be a positive finite number");
    }
    const requestIntervalMs =
      options.requestIntervalMs ?? CONFIG.provider.requestIntervalMs.default;
    if (!Number.isFinite(requestIntervalMs) || requestIntervalMs < 0) {
      throw new RangeError("requestIntervalMs must be a non-negative finite number");
    }
    const timeoutMs = options.timeoutMs ?? CONFIG.provider.requestTimeoutMs.default;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new RangeError("timeoutMs must be a positive finite number");
    }

    this.auth = auth;
    this.baseUrl = baseUrl;
    this.language = language;
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? loggerFor("metadata.tmdb");
    this.throttle = new SerialThrottle({ intervalMs: requestIntervalMs });
    this.cache = new PayloadCache({
      ttlMs: cacheTtlMs,
      maxEntries: cacheMaxEntries,
      maxBytes: cacheMaxBytes,
      now: this.now,
    });
    // No transport retries: the serial throttle plus a queue-wide defer on a
    // Retry-After is this provider's retry policy, and a second, blind curve
    // underneath it would bypass the pacing it exists to keep.
    this.http = createHttpClient({
      baseUrl: this.baseUrl,
      headers: { accept: "application/json" },
      timeoutMs,
      retries: 0,
      fetch: options.fetch,
      now: this.now,
    });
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
    const providerId = requireProviderId(subject.providerId);
    const resolvedIncludes = resolveIncludes(includes);
    const path = `${ENTITY_PATH[kind]}/${encodeURIComponent(providerId)}`;
    const key = cacheKey(["lookup", kind, providerId, [...resolvedIncludes].sort(), this.language]);

    const entry = await this.cachedPayload(key, path, this.lookupParams(resolvedIncludes));
    try {
      return parseEntity(kind, entry.payload, entry.fetchedAtMs);
    } catch (error) {
      // A cached payload that cannot be parsed must not poison later calls.
      if (ProviderError.is(error) && error.kind === "invalid-response") {
        this.cache.forget(key);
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
    const term = searchTerm(query);
    const limit = normaliseLimit(query.limit);
    const key = cacheKey(["search", tmdbKind, term, limit, this.language]);

    const params = new URLSearchParams();
    params.set("query", term);
    params.set("language", this.language);
    params.set("page", "1");

    const entry = await this.cachedPayload(key, SEARCH_PATH[tmdbKind], params);
    if (!isRecord(entry.payload) || !Array.isArray(entry.payload.results)) {
      throw invalidResponse('search response must contain a "results" array');
    }
    const results = entry.payload.results;
    const rows = limit === null ? results : results.slice(0, limit);
    return rows.map((row, index) => {
      if (!isRecord(row)) throw invalidResponse(`results[${index}] must be an object`);
      return parseCandidate(tmdbKind, row);
    });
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
      await this.fetchJson("configuration", new URLSearchParams());
      return { status: 200, reason: null };
    } catch (error) {
      if (ProviderError.is(error)) return { status: error.status, reason: error.message };
      return {
        status: null,
        reason: error instanceof Error ? error.message : String(error),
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
    const tmdbKind = requireScreenKind(kind);
    const id = requireProviderId(providerId);
    const resolvedIncludes = resolveIncludes(includes);
    const path = `${ENTITY_PATH[tmdbKind]}/${encodeURIComponent(id)}`;
    const key = cacheKey([
      "lookup",
      tmdbKind,
      id,
      [...resolvedIncludes].sort(),
      this.language,
    ]);
    const entry = await this.cachedPayload(key, path, this.lookupParams(resolvedIncludes));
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
    const tmdbKind = requireScreenKind(kind);
    if (typeof term !== "string" || term.trim() === "") {
      throw new TypeError("a TMDB screen search needs a non-empty title");
    }
    const query = term.trim();
    const resolvedLanguage = screenListLanguage(language, this.language);
    const pageNo = screenListPage(page);
    const params = new URLSearchParams();
    params.set("query", query);
    params.set("language", resolvedLanguage);
    params.set("page", String(pageNo));
    const key = cacheKey(["search", tmdbKind, query, null, resolvedLanguage, pageNo]);
    const entry = await this.cachedPayload(key, SEARCH_PATH[tmdbKind], params);
    return entry.payload;
  }

  /** TMDB's trending list for one screen kind and time window. */
  async screenTrending(
    kind: TmdbScreenKind,
    window: TmdbTrendingWindow,
    options: TmdbScreenListOptions = {},
  ): Promise<unknown> {
    const tmdbKind = requireScreenKind(kind);
    const resolvedWindow = requireTrendingWindow(window);
    const page = screenListPage(options.page);
    const language = screenListLanguage(options.language, this.language);
    const path = `trending/${tmdbKind === "movie" ? "movie" : "tv"}/${resolvedWindow}`;
    const params = new URLSearchParams();
    params.set("language", language);
    params.set("page", String(page));
    const key = cacheKey(["screen-trending", tmdbKind, resolvedWindow, page, language]);
    const entry = await this.cachedPayload(key, path, params);
    return entry.payload;
  }

  /** One of TMDB's fixed movie or TV list endpoints. */
  async screenList(
    kind: TmdbScreenKind,
    list: TmdbScreenList,
    options: TmdbScreenListOptions = {},
  ): Promise<unknown> {
    const tmdbKind = requireScreenKind(kind);
    const resolvedList = requireListForKind(tmdbKind, list);
    const page = screenListPage(options.page);
    const language = screenListLanguage(options.language, this.language);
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
    const key = cacheKey(["screen-list", tmdbKind, resolvedList, page, region, language]);
    const entry = await this.cachedPayload(key, path, params);
    return entry.payload;
  }

  /** TMDB's filtered discover endpoint for movies or series. */
  async screenDiscover(
    kind: TmdbScreenKind,
    options: TmdbScreenDiscoverOptions = {},
  ): Promise<unknown> {
    const tmdbKind = requireScreenKind(kind);
    const page = screenListPage(options.page);
    const language = screenListLanguage(options.language, this.language);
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
    const key = cacheKey([
      "screen-discover",
      tmdbKind,
      [...params.entries()].sort(([left], [right]) => left.localeCompare(right)),
    ]);
    const entry = await this.cachedPayload(key, path, params);
    return entry.payload;
  }

  /** The genre list for one screen kind, for filter chips and labels. */
  /**
   * TMDB's country list, for the settings region picker. No language parameter:
   * the response carries both the English and native names, and the picker
   * localizes labels in the browser.
   */
  async screenCountries(): Promise<unknown> {
    const key = cacheKey(["screen-countries"]);
    const entry = await this.cachedPayload(key, "configuration/countries", new URLSearchParams());
    return entry.payload;
  }

  /** TMDB's officially supported translation tags, for the language picker. */
  async screenPrimaryTranslations(): Promise<unknown> {
    const key = cacheKey(["screen-primary-translations"]);
    const entry = await this.cachedPayload(
      key,
      "configuration/primary_translations",
      new URLSearchParams(),
    );
    return entry.payload;
  }

  async screenGenres(kind: TmdbScreenKind, language?: string): Promise<unknown> {
    const tmdbKind = requireScreenKind(kind);
    const resolvedLanguage = screenListLanguage(language, this.language);
    const path = `genre/${tmdbKind === "movie" ? "movie" : "tv"}/list`;
    const params = new URLSearchParams();
    params.set("language", resolvedLanguage);
    const key = cacheKey(["screen-genres", tmdbKind, resolvedLanguage]);
    const entry = await this.cachedPayload(key, path, params);
    return entry.payload;
  }

  /** One season document, including its episodes and poster path. */
  async screenSeason(seriesId: string, seasonNumber: number): Promise<unknown> {
    const id = requireProviderId(seriesId);
    const season = requireWholeNumber(seasonNumber, "seasonNumber");
    const path = `tv/${encodeURIComponent(id)}/season/${season}`;
    const params = new URLSearchParams();
    params.set("language", this.language);
    const key = cacheKey(["screen-season", id, season, this.language]);
    const entry = await this.cachedPayload(key, path, params);
    return entry.payload;
  }

  /** One episode document; the season document is not fetched first. */
  async screenEpisode(
    seriesId: string,
    seasonNumber: number,
    episodeNumber: number,
  ): Promise<unknown> {
    const id = requireProviderId(seriesId);
    const season = requireWholeNumber(seasonNumber, "seasonNumber");
    const episode = requireWholeNumber(episodeNumber, "episodeNumber");
    const path = `tv/${encodeURIComponent(id)}/season/${season}/episode/${episode}`;
    const params = new URLSearchParams();
    params.set("language", this.language);
    const key = cacheKey(["screen-episode", id, season, episode, this.language]);
    const entry = await this.cachedPayload(key, path, params);
    return entry.payload;
  }

  /**
   * TMDB's translation of an IMDb or TVDB id into its own film or show record.
   * It is the only bridge to those identities: neither service's API is spoken
   * here.
   */
  async screenFind(source: TmdbExternalSource, externalId: string): Promise<unknown> {
    const resolved = requireExternalSource(source);
    const id = requireExternalId(externalId);
    const path = `find/${encodeURIComponent(id)}`;
    const params = new URLSearchParams();
    params.set("external_source", EXTERNAL_SOURCE_PARAM[resolved]);
    params.set("language", this.language);
    const key = cacheKey(["screen-find", resolved, id, this.language]);
    const entry = await this.cachedPayload(key, path, params);
    return entry.payload;
  }

  private lookupParams(includes: readonly string[]): URLSearchParams {
    const params = new URLSearchParams();
    params.set("language", this.language);
    if (includes.length > 0) params.set("append_to_response", [...includes].sort().join(","));
    return params;
  }

  private async cachedPayload(
    key: string,
    path: string,
    params: URLSearchParams,
  ): Promise<{ readonly payload: unknown; readonly fetchedAtMs: number }> {
    const cached = this.cache.read(key);
    if (cached !== null) {
      this.logger.debug("answered from the payload cache", { provider: this.id, path });
      return cached;
    }
    const payload = await this.fetchJson(path, params);
    return this.cache.write(key, payload, this.now());
  }

  private async fetchJson(path: string, params: URLSearchParams): Promise<unknown> {
    return this.throttle.run(() => this.requestJson(path, params));
  }

  private async requestJson(path: string, params: URLSearchParams): Promise<unknown> {
    const query = new URLSearchParams(params);
    // A v3 key travels as a query parameter; a v4 read token travels as a
    // bearer header, so it never reaches a URL that could be logged. The
    // client's error messages carry the path only, and so does every message
    // this file builds.
    const request =
      this.auth.kind === "key"
        ? (() => {
            query.set("api_key", this.auth.value);
            return { url: `${this.baseUrl}/${path}?${query.toString()}`, headers: undefined };
          })()
        : {
            url: `${this.baseUrl}/${path}?${query.toString()}`,
            headers: { authorization: `Bearer ${this.auth.value}` },
          };

    try {
      return await this.http.getJson(
        request.url,
        request.headers === undefined ? undefined : { headers: request.headers },
      );
    } catch (cause) {
      if (!HttpError.is(cause)) throw cause;
      throw this.translate(cause, path);
    }
  }

  /**
   * The transport vocabulary into the provider one. Three rules are TMDB's,
   * not the transport's: a 404 is a `missing` fact, 401/403 is a key or access
   * problem (`auth` in this port's spelling), and a 429 defers the whole queue
   * rather than one call, because the limit is about the key.
   */
  private translate(error: HttpError, path: string): ProviderError {
    const status = error.status;
    const retryAfterMs = error.retryAfterMs;
    const cause = { cause: error };

    if (error.kind === "auth") {
      return new ProviderError("auth", `TMDB refused the request for ${path}`, {
        ...cause,
        status,
      });
    }
    if (error.kind === "rate-limited") {
      if (retryAfterMs !== null) this.throttle.defer(retryAfterMs);
      return new ProviderError("rate-limited", `TMDB rate-limited ${path}`, {
        ...cause,
        status,
        retryAfterMs,
      });
    }
    if (error.kind === "unreachable") {
      if (retryAfterMs !== null && (status === 502 || status === 503 || status === 504)) {
        this.throttle.defer(retryAfterMs);
      }
      return new ProviderError(
        "unavailable",
        status === null ? `TMDB request failed for ${path}` : `TMDB is unavailable (${status})`,
        { ...cause, status, retryAfterMs },
      );
    }
    if (status === 404 || status === 410) {
      return new ProviderError("missing", `TMDB has no ${path}`, { ...cause, status });
    }
    if (error.kind === "unsupported" || error.kind === "blocked-host") {
      // The URL never became a request this client may make: that is a broken
      // baseUrl, not a provider outage.
      return new ProviderError(
        "unavailable",
        `TMDB request for ${path} was refused by the transport`,
        { ...cause, status },
      );
    }
    return new ProviderError(
      "invalid-response",
      `TMDB returned a payload for ${path} that cannot be used`,
      { ...cause, status },
    );
  }
}
