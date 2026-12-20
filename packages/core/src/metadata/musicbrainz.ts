/**
 * The direct MusicBrainz adapter.
 *
 * No Servarr proxy sits in front of this: a proxy is a single point that takes
 * every install down at once. The adapter owns translation, not transport: the
 * shared client bounds, locks and re-reads every exchange, while this file
 * keeps the provider's raw payload beside the flattened view, maps the
 * transport kinds into a closed provider vocabulary, and treats a 404 as a
 * recorded fact rather than an outage.
 *
 * Parsing is defensive by design: half-filled entities are worse than a
 * refusal, because a missing media list reads as "no discs" and is then stored
 * as truth. Any unexpected shape raises `invalid-response` for the whole call.
 */

import { stripTrailingSlash } from "../text/values.js";
import { CONFIG } from "../config/index.js";
import { createHttpClient, HttpError, type HttpClient } from "../http/index.js";
import {
  DEFAULT_PAYLOAD_CACHE_MAX_ENTRIES,
  PayloadCache,
  type CachedPayload,
  type PayloadCacheStore,
} from "./cache.js";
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
  type ProviderCredit,
  type ProviderEntity,
  type ProviderLabel,
  type ProviderLifeSpan,
  type ProviderMedia,
  type ProviderReleaseGroupRef,
  type ProviderSubject,
  type SearchQuery,
  type SubjectKind,
} from "./types.js";
import { SerialThrottle, type SerialThrottleOptions } from "./throttle.js";
import { attributeRefusal, providerQueueFor } from "../provider-pacing.js";
import { blockReasonFor, defaultBlockMs } from "../persist/provider-blocks.js";
import { isRecord } from "../json.js";
import { foldKey } from "../text/index.js";

export const MUSICBRAINZ_PROVIDER_ID = "musicbrainz";
export const DEFAULT_MUSICBRAINZ_BASE_URL = "https://musicbrainz.org/ws/2";
export const DEFAULT_MUSICBRAINZ_CACHE_TTL_MS = 24 * 60 * 60 * 1_000;
export const DEFAULT_MUSICBRAINZ_CACHE_MAX_ENTRIES = DEFAULT_PAYLOAD_CACHE_MAX_ENTRIES;
/**
 * The entry count alone is not a memory bound: one release lookup with media,
 * recordings and relations can be a megabyte, so five hundred of them is a
 * cache that can outgrow the process. The byte budget is the real ceiling and
 * the entry count is the backstop for many tiny payloads.
 */
export const DEFAULT_MUSICBRAINZ_CACHE_MAX_BYTES = 32 * 1024 * 1024;
/**
 * How long a search ranking may be reused.
 *
 * Shorter than an entity on purpose: a ranking is an answer at a point in time,
 * while a release payload is a fact. Long enough that an album whose release
 * lookup was refused during a busy spell does not repeat the search when the
 * retry runs, which is half the calls a backfill spends on the rate limiter.
 */
export const DEFAULT_MUSICBRAINZ_SEARCH_CACHE_TTL_MS = 15 * 60 * 1_000;

/**
 * The kinds this provider actually indexes. `movie` and `series` are in the
 * port because TMDB serves them; they are absent here, and a lookup for one is
 * refused rather than answered.
 */
const MUSICBRAINZ_KINDS = [
  "artist",
  "release-group",
  "release",
  "recording",
  "work",
] as const;
type MusicBrainzKind = (typeof MUSICBRAINZ_KINDS)[number];

const ENTITY_PATH: Readonly<Record<MusicBrainzKind, string>> = {
  artist: "artist",
  "release-group": "release-group",
  release: "release",
  recording: "recording",
  work: "work",
};

const SEARCH_RESULT_KEY: Readonly<Record<MusicBrainzKind, string>> = {
  artist: "artists",
  "release-group": "release-groups",
  release: "releases",
  recording: "recordings",
  work: "works",
};

const SEARCH_TITLE_FIELD: Readonly<Record<MusicBrainzKind, string>> = {
  artist: "artist",
  "release-group": "releasegroup",
  release: "release",
  recording: "recording",
  work: "work",
};

/**
 * Only includes this adapter understands or deliberately passes through as raw
 * payload are accepted. A typo is a bug in the caller, not a silent no-op.
 */
export const SUPPORTED_MUSICBRAINZ_INCLUDES: Readonly<Record<SubjectKind, ReadonlySet<string>>> = {
  artist: new Set([
    "aliases",
    "annotation",
    "artist-rels",
    "url-rels",
    "genres",
    "tags",
    "ratings",
    "releases",
    "release-groups",
    "works",
  ]),
  "release-group": new Set([
    "artist-credits",
    "artists",
    "annotation",
    "releases",
    "artist-rels",
    "url-rels",
    "genres",
    "tags",
    "ratings",
  ]),
  release: new Set([
    "artist-credits",
    "artists",
    "annotation",
    "labels",
    "recordings",
    "media",
    "release-groups",
    "discids",
    "isrcs",
    "artist-rels",
    "url-rels",
    "recording-level-rels",
    "release-group-level-rels",
    "work-level-rels",
    "genres",
    "tags",
    "ratings",
  ]),
  recording: new Set([
    "artist-credits",
    "artists",
    "annotation",
    "releases",
    "release-groups",
    "isrcs",
    "artist-rels",
    "url-rels",
    "work-rels",
    "genres",
    "tags",
    "ratings",
  ]),
  work: new Set([
    "aliases",
    "annotation",
    "artist-rels",
    "work-rels",
    "url-rels",
    "genres",
    "tags",
    "ratings",
  ]),
  // No include makes a screen kind a MusicBrainz entity. These sets are empty
  // because the kind is refused before an include is resolved, and a populated
  // set here would be a promise the provider cannot keep.
  movie: new Set(),
  series: new Set(),
};

export const DEFAULT_MUSICBRAINZ_INCLUDES: Readonly<Record<SubjectKind, readonly string[]>> = {
  artist: ["aliases"],
  "release-group": ["artist-credits"],
  release: ["artist-credits", "labels", "media", "recordings", "release-groups"],
  recording: ["artist-credits"],
  work: [],
  movie: [],
  series: [],
};

export type MetadataFetchLike = typeof globalThis.fetch;

export interface MusicBrainzOptions {
  /** MusicBrainz rejects requests without one; there is no usable default. */
  readonly userAgent: string;
  readonly baseUrl?: string;
  readonly throttle?: SerialThrottle | SerialThrottleOptions;
  /** Clock for `fetchedAt` and cache expiry; injected so tests never wait. */
  readonly now?: () => number;
  readonly cache?: boolean;
  readonly cacheTtlMs?: number;
  readonly cacheMaxEntries?: number;
  /** Byte budget for the payload cache; a payload larger than this is not kept. */
  readonly cacheMaxBytes?: number;
  /** Persistent second level beside the in-process cache; absent keeps it in memory. */
  readonly cacheStore?: PayloadCacheStore;
  /** How old an expired payload may be and still stand in during an outage. */
  readonly cacheStaleMaxAgeMs?: number;
  /** How long one search ranking is reused; zero turns search caching off. */
  readonly searchCacheTtlMs?: number;
  /** Defaults to `CONFIG.provider.requestTimeoutMs`, a read a person may be waiting on. */
  readonly timeoutMs?: number;
  readonly fetch?: MetadataFetchLike;
}

type JsonRecord = Record<string, unknown>;

function optionalBoolean(record: JsonRecord, key: string): boolean | undefined {
  const value = record[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw invalidResponse(`${key} must be a boolean`);
  return value;
}

function optionalNumber(record: JsonRecord, key: string): number | null {
  const value = record[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw invalidResponse(`${key} must be a non-negative finite number`);
  }
  return value;
}

function stringArray(record: JsonRecord, key: string): string[] {
  const value = record[key];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidResponse(`${key} must be an array`);
  return value.map((item) => {
    if (typeof item !== "string") throw invalidResponse(`${key} must contain only strings`);
    return item;
  });
}

function parseAliases(payload: JsonRecord): ProviderAlias[] {
  const value = payload.aliases;
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidResponse("aliases must be an array");
  return value.map((entry, index) => {
    if (!isRecord(entry)) throw invalidResponse(`aliases[${index}] must be an object`);
    return {
      name: requiredStringField(entry, "name"),
      sortName: optionalStringField(entry, "sort-name"),
      locale: optionalStringField(entry, "locale"),
      type: optionalStringField(entry, "type"),
      primary: optionalBoolean(entry, "primary") ?? false,
      begin: optionalStringField(entry, "begin"),
      end: optionalStringField(entry, "end"),
    };
  });
}

function parseAliasPayload(payload: unknown): ProviderAlias[] {
  if (!isRecord(payload)) throw invalidResponse("response must be a JSON object");
  return parseAliases(payload);
}

function parseLifeSpan(value: unknown): ProviderLifeSpan | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) throw invalidResponse("life-span must be an object");
  return {
    begin: optionalStringField(value, "begin"),
    end: optionalStringField(value, "end"),
    ended: optionalBoolean(value, "ended") ?? false,
  };
}

/**
 * An area's display name. Areas nest (a city inside a country) and the name is
 * the only part a picker shows; the id stays in `raw`.
 */
function parseAreaName(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) throw invalidResponse(`${field} must be an object`);
  return optionalStringField(value, "name");
}

/** Search tags are already ranked by the index; the picker needs a few. */
const SEARCH_TAG_LIMIT = 5;

function parseTagNames(record: JsonRecord, field: "tags" | "genres" = "tags"): string[] {
  const value = record[field];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidResponse(`${field} must be an array`);
  const names: string[] = [];
  for (const [index, entry] of value.entries()) {
    if (!isRecord(entry)) throw invalidResponse(`${field}[${index}] must be an object`);
    const name = optionalStringField(entry, "name");
    if (name !== null && !names.includes(name)) names.push(name);
    if (names.length >= SEARCH_TAG_LIMIT) break;
  }
  return names;
}

function artistImageOf(payload: JsonRecord): string | null {
  if (!Array.isArray(payload.relations)) return null;
  for (const relation of payload.relations) {
    if (!isRecord(relation) || relation.type !== "image" || !isRecord(relation.url)) continue;
    const resource = relation.url.resource;
    const url = typeof resource === "string" ? URL.parse(resource) : null;
    const prefix = "/wiki/File:";
    if (url?.origin !== "https://commons.wikimedia.org" ||
      !url.pathname.startsWith(prefix) || url.pathname.length === prefix.length) continue;
    return `https://commons.wikimedia.org/wiki/Special:FilePath/${url.pathname.slice(prefix.length)}?width=500`;
  }
  return null;
}

function parseCredits(payload: JsonRecord, role: ProviderCredit["role"]): ProviderCredit[] {
  const value = payload["artist-credit"];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidResponse("artist-credit must be an array");
  return value.map((entry, order) => {
    if (!isRecord(entry)) throw invalidResponse(`artist-credit[${order}] must be an object`);
    const artist = entry.artist;
    if (!isRecord(artist)) throw invalidResponse(`artist-credit[${order}].artist must be an object`);
    const artistId = optionalStringField(artist, "id");
    const name =
      optionalStringField(entry, "name") ?? requiredStringField(artist, "name");
    return { artistId, name, role, order };
  });
}

function parseCreditText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) throw invalidResponse("artist-credit must be an array");
  const parts: string[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) throw invalidResponse("artist-credit entries must be objects");
    const artist = entry.artist;
    if (!isRecord(artist)) throw invalidResponse("artist-credit artist must be an object");
    const name = optionalStringField(entry, "name") ?? requiredStringField(artist, "name");
    parts.push(name);
    const joinPhrase = optionalStringField(entry, "joinphrase");
    if (joinPhrase !== null) parts.push(joinPhrase);
  }
  const text = parts.join("").trim();
  return text === "" ? null : text;
}

function parseLabels(payload: JsonRecord): ProviderLabel[] {
  const value = payload["label-info"];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidResponse("label-info must be an array");
  return value.map((entry, index) => {
    if (!isRecord(entry)) throw invalidResponse(`label-info[${index}] must be an object`);
    const label = entry.label;
    if (label !== undefined && label !== null && !isRecord(label)) {
      throw invalidResponse(`label-info[${index}].label must be an object or null`);
    }
    return {
      name: label ? optionalStringField(label, "name") : null,
      catalogueNumber: optionalStringField(entry, "catalog-number"),
    };
  });
}

function parseMedia(payload: JsonRecord): ProviderMedia[] {
  const value = payload.media;
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidResponse("media must be an array");

  // One provider media entry is one disc. Aggregating by format keeps the
  // flattened view useful ("2×CD, 21 tracks") without pretending discs are
  // interchangeable rows.
  const byFormat = new Map<string, { format: string | null; discCount: number; trackCount: number }>();
  for (const [index, entry] of value.entries()) {
    if (!isRecord(entry)) throw invalidResponse(`media[${index}] must be an object`);
    const format = optionalStringField(entry, "format");
    const trackCount = mediaTrackCount(entry, index);
    const key = format ?? "";
    const existing = byFormat.get(key);
    if (existing === undefined) {
      byFormat.set(key, { format, discCount: 1, trackCount });
    } else {
      existing.discCount += 1;
      existing.trackCount += trackCount;
    }
  }
  return [...byFormat.values()];
}

function mediaTrackCount(entry: JsonRecord, index: number): number {
  const declared = entry["track-count"];
  if (declared !== undefined) {
    if (typeof declared !== "number" || !Number.isInteger(declared) || declared < 0) {
      throw invalidResponse(`media[${index}].track-count must be a non-negative integer`);
    }
    return declared;
  }
  const tracks = entry.tracks;
  if (tracks === undefined || tracks === null) return 0;
  if (!Array.isArray(tracks) || !tracks.every(isRecord)) {
    throw invalidResponse(`media[${index}].tracks must be an array of objects`);
  }
  return tracks.length;
}

function parseReleaseGroupRef(value: unknown): ProviderReleaseGroupRef | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) throw invalidResponse("release-group must be an object");
  return {
    id: requiredStringField(value, "id"),
    title: requiredStringField(value, "title"),
    primaryType: optionalStringField(value, "primary-type"),
    secondaryTypes: stringArray(value, "secondary-types"),
    firstReleaseDate: parseProviderDate(value["first-release-date"], "first-release-date"),
  };
}

function parseScore(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  const numeric =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(numeric)) throw invalidResponse("score must be numeric");
  return Math.min(100, Math.max(0, numeric));
}

function baseFields(provider: string, payload: JsonRecord, name: string, fetchedAtMs: number) {
  const id = requiredStringField(payload, "id");
  return {
    provider,
    id,
    name,
    sortName: optionalStringField(payload, "sort-name"),
    disambiguation: optionalStringField(payload, "disambiguation"),
    providerIds: { [provider]: id } as Readonly<Record<string, string>>,
    fetchedAt: new Date(fetchedAtMs).toISOString(),
    score: null,
    confidence: null,
    raw: payload,
  };
}

function parseEntity(
  provider: string,
  kind: MusicBrainzKind,
  payload: unknown,
  fetchedAtMs: number,
): ProviderEntity {
  if (!isRecord(payload)) throw invalidResponse("response must be a JSON object");

  switch (kind) {
    case "artist": {
      const name = requiredStringField(payload, "name");
      return {
        ...baseFields(provider, payload, name, fetchedAtMs),
        kind: "artist",
        aliases: parseAliases(payload),
        type: optionalStringField(payload, "type"),
        country: optionalStringField(payload, "country"),
        area: parseAreaName(payload.area, "area"),
        beginArea: parseAreaName(payload["begin-area"], "begin-area"),
        gender: optionalStringField(payload, "gender"),
        lifeSpan: parseLifeSpan(payload["life-span"]),
        tags: parseTagNames(payload),
        genres: parseTagNames(payload, "genres"),
        imageUrl: artistImageOf(payload),
      };
    }
    case "release-group": {
      const title = requiredStringField(payload, "title");
      return {
        ...baseFields(provider, payload, title, fetchedAtMs),
        kind: "release-group",
        title,
        primaryType: optionalStringField(payload, "primary-type"),
        secondaryTypes: stringArray(payload, "secondary-types"),
        firstReleaseDate: parseProviderDate(payload["first-release-date"], "first-release-date"),
        credits: parseCredits(payload, "album-artist"),
      };
    }
    case "release": {
      const title = requiredStringField(payload, "title");
      return {
        ...baseFields(provider, payload, title, fetchedAtMs),
        kind: "release",
        title,
        date: parseProviderDate(payload.date, "date"),
        country: optionalStringField(payload, "country"),
        status: optionalStringField(payload, "status"),
        barcode: optionalStringField(payload, "barcode"),
        labels: parseLabels(payload),
        media: parseMedia(payload),
        releaseGroup: parseReleaseGroupRef(payload["release-group"]),
        credits: parseCredits(payload, "album-artist"),
      };
    }
    case "recording": {
      const title = requiredStringField(payload, "title");
      return {
        ...baseFields(provider, payload, title, fetchedAtMs),
        kind: "recording",
        title,
        lengthMs: optionalNumber(payload, "length"),
        credits: parseCredits(payload, "recording-artist"),
      };
    }
    case "work": {
      const title = requiredStringField(payload, "title");
      return {
        ...baseFields(provider, payload, title, fetchedAtMs),
        kind: "work",
        title,
        type: optionalStringField(payload, "type"),
        language: optionalStringField(payload, "language"),
        // Work relations (composer, lyricist) arrive only as artist-rels and
        // stay in `raw` until a relation vocabulary exists; an empty list is
        // honest, an invented composer is not.
        credits: [],
      };
    }
    default: {
      const exhaustive: never = kind;
      throw new TypeError(`unsupported subject kind: ${String(exhaustive)}`);
    }
  }
}

/**
 * The alias a hit was found through, or null.
 *
 * The artist search index returns each hit's aliases, so this is a comparison
 * against data already in the answer — no second request and no cache entry.
 * The canonical name is checked first: an artist whose name happens to equal a
 * term is not explained by an alias.
 */
function matchedAliasOf(entry: Record<string, unknown>, term: string | undefined): string | null {
  if (term === undefined) return null;
  const aliases = entry.aliases;
  if (!Array.isArray(aliases)) return null;
  const folded = foldKey(term);
  const canonical = typeof entry.name === "string" ? foldKey(entry.name) : "";
  if (canonical === folded) return null;
  for (const alias of aliases) {
    if (isRecord(alias) && typeof alias.name === "string" && foldKey(alias.name) === folded) {
      return alias.name;
    }
  }
  return null;
}

function parseSearchResults(
  provider: string,
  kind: MusicBrainzKind,
  payload: unknown,
  limit: number,
  artistTerm: string | undefined,
): ProviderCandidate[] {
  if (!isRecord(payload)) throw invalidResponse("search response must be a JSON object");
  const key = SEARCH_RESULT_KEY[kind];
  const results = payload[key];
  if (!Array.isArray(results)) throw invalidResponse(`search response must contain a "${key}" array`);

  // `limit` is a request parameter, not a promise about the response. A
  // provider that answers with thousands of rows inside one allowed body would
  // otherwise be amplified into one object per row; the caller asked for the
  // first `limit` and that is what it gets.
  return results.slice(0, limit).map((entry, index) => {
    if (!isRecord(entry)) throw invalidResponse(`${key}[${index}] must be an object`);
    const providerId = requiredStringField(entry, "id");
    const name =
      kind === "artist" ? requiredStringField(entry, "name") : requiredStringField(entry, "title");
    const score = parseScore(entry.score);
    const date =
      kind === "release"
        ? parseProviderDate(entry.date, "date")
        : kind === "release-group"
          ? parseProviderDate(entry["first-release-date"], "first-release-date")
          : null;
    return {
      provider,
      providerId,
      kind,
      name,
      sortName: optionalStringField(entry, "sort-name"),
      disambiguation: optionalStringField(entry, "disambiguation"),
      score,
      confidence: score === null ? null : score / 100,
      artist: parseCreditText(entry["artist-credit"]),
      date,
      // The artist index calls the entity's type `type`; release-ish indexes
      // call it `primary-type`. Reading the wrong key was why a picker showed
      // two artists with no visible difference.
      primaryType: optionalStringField(entry, kind === "artist" ? "type" : "primary-type"),
      secondaryTypes: stringArray(entry, "secondary-types"),
      matchedAlias: kind === "artist" ? matchedAliasOf(entry, artistTerm) : null,
      country: kind === "artist" ? optionalStringField(entry, "country") : null,
      area: kind === "artist" ? parseAreaName(entry.area, "area") : null,
      beginArea: kind === "artist" ? parseAreaName(entry["begin-area"], "begin-area") : null,
      lifeSpan: kind === "artist" ? parseLifeSpan(entry["life-span"]) : null,
      gender: kind === "artist" ? optionalStringField(entry, "gender") : null,
      tags: kind === "artist" ? parseTagNames(entry) : [],
    };
  });
}

function cacheKey(path: string, includes: readonly string[]): string {
  return `${path}?inc=${[...includes].sort().join("+")}`;
}

function searchCacheKey(kind: MusicBrainzKind, query: string, limit: number): string {
  return `search/${ENTITY_PATH[kind]}?query=${query}&limit=${limit}`;
}

/** A transport refusal, not a malformed answer or a wrong credential. */
function isProviderOutage(error: unknown): boolean {
  return (
    ProviderError.is(error) &&
    (error.kind === "unavailable" || error.kind === "rate-limited")
  );
}

/**
 * A cheap size for a parsed payload is the cache's business now (`cache.ts`);
 * this file no longer measures one itself.
 */

function resolveIncludes(kind: MusicBrainzKind, includes?: readonly string[]): readonly string[] {
  if (includes === undefined) return DEFAULT_MUSICBRAINZ_INCLUDES[kind];
  const supported = SUPPORTED_MUSICBRAINZ_INCLUDES[kind];
  return includes.map((include) => {
    if (typeof include !== "string" || include.trim() === "") {
      throw new TypeError("a MusicBrainz include must be a non-empty string");
    }
    if (!supported.has(include)) {
      throw new TypeError(
        `MusicBrainz ${kind} lookup does not support include "${include}" (supported: ${[
          ...supported,
        ].join(", ")})`,
      );
    }
    return include;
  });
}

function requireProviderId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError("providerId must be a non-empty string");
  }
  return value;
}

function searchTerm(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${field} must be a non-empty string`);
  }
  return value.trim();
}

const LUCENE_SPECIAL = /([+\-!(){}[\]^"~*?:\\/&|])/g;

function escapeLucene(value: string): string {
  return value.replace(LUCENE_SPECIAL, "\\$1");
}

function buildSearchClauses(kind: MusicBrainzKind, query: SearchQuery): string[] {
  const clauses: string[] = [];

  // The entity's own title is the selective clause, so it leads; the artist
  // narrows it and the release group narrows it further.
  const title = searchTerm(query.title, "title");
  if (title !== undefined) {
    clauses.push(`${SEARCH_TITLE_FIELD[kind]}:"${escapeLucene(title)}"`);
  }

  const artist = searchTerm(query.artist, "artist");
  if (artist !== undefined) {
    // An artist search is a question about a name a person knows, and for a
    // non-Latin or romanised name that is often an alias. The artist index
    // exposes `alias` beside `artist`, so one clause asks both; the provider's
    // score still puts an exact name match first. Every other kind searches an
    // artist credit, where an alias clause would match the wrong index.
    clauses.push(
      kind === "artist"
        ? `(artist:"${escapeLucene(artist)}" OR alias:"${escapeLucene(artist)}")`
        : `artist:"${escapeLucene(artist)}"`,
    );
  }

  const releaseGroup = searchTerm(query.releaseGroup, "releaseGroup");
  if (releaseGroup !== undefined) {
    // Only the release-group index exposes a release-group title field. The
    // release and recording indexes expose an MBID (`rgid`), not a title, so
    // pretending the same clause works there would silently return nothing.
    if (kind !== "release-group") {
      throw new TypeError(
        `MusicBrainz does not index release-group titles on ${kind} searches; search release-groups instead`,
      );
    }
    clauses.push(`releasegroup:"${escapeLucene(releaseGroup)}"`);
  }

  return [...new Set(clauses)];
}

function normaliseLimit(value: unknown): number {
  if (value === undefined) return 25;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 100) {
    throw new RangeError("limit must be an integer between 1 and 100");
  }
  return value;
}

/**
 * The kind guard that makes the refusal explicit. A provider asked for a kind
 * it does not hold says so; answering "nothing found" would be stored as a fact
 * about a film MusicBrainz never indexed.
 */
function requireMusicKind(kind: SubjectKind): MusicBrainzKind {
  const found = MUSICBRAINZ_KINDS.find((candidate) => candidate === kind);
  if (found === undefined) {
    throw new ProviderError(
      "unsupported",
      `MusicBrainz does not serve ${kind} identities; screen subjects come from a provider like TMDB`,
    );
  }
  return found;
}

export class MusicBrainzProvider implements MetadataProvider {
  readonly id = MUSICBRAINZ_PROVIDER_ID;

  private readonly baseUrl: string;
  private readonly throttle: SerialThrottle;
  private readonly now: () => number;
  private readonly http: HttpClient;
  private readonly cache: PayloadCache;
  private readonly searchCacheTtlMs: number;
  /** One in-flight request per cache key, so concurrent callers share the answer. */
  private readonly inflight = new Map<string, Promise<CachedPayload>>();

  constructor(options: MusicBrainzOptions) {
    const userAgent = typeof options?.userAgent === "string" ? options.userAgent.trim() : "";
    if (userAgent === "") {
      throw new TypeError(
        "A MusicBrainz User-Agent is required: MusicBrainz rejects requests without a user agent, so set one like \"Freebootarr/0.1 ( https://example.invalid/contact )\".",
      );
    }

    const baseUrl = stripTrailingSlash((options.baseUrl ?? DEFAULT_MUSICBRAINZ_BASE_URL));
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

    const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_MUSICBRAINZ_CACHE_TTL_MS;
    if (!Number.isFinite(cacheTtlMs) || cacheTtlMs < 0) {
      throw new RangeError("cacheTtlMs must be a non-negative finite number");
    }
    const cacheMaxEntries = options.cacheMaxEntries ?? DEFAULT_MUSICBRAINZ_CACHE_MAX_ENTRIES;
    if (!Number.isInteger(cacheMaxEntries) || cacheMaxEntries < 1) {
      throw new RangeError("cacheMaxEntries must be a positive integer");
    }
    const cacheMaxBytes = options.cacheMaxBytes ?? DEFAULT_MUSICBRAINZ_CACHE_MAX_BYTES;
    if (!Number.isFinite(cacheMaxBytes) || cacheMaxBytes < 1) {
      throw new RangeError("cacheMaxBytes must be a positive finite number");
    }
    const searchCacheTtlMs =
      options.searchCacheTtlMs ?? DEFAULT_MUSICBRAINZ_SEARCH_CACHE_TTL_MS;
    if (!Number.isFinite(searchCacheTtlMs) || searchCacheTtlMs < 0) {
      throw new RangeError("searchCacheTtlMs must be a non-negative finite number");
    }
    this.searchCacheTtlMs = searchCacheTtlMs;
    const timeoutMs = options.timeoutMs ?? CONFIG.provider.requestTimeoutMs.default;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new RangeError("timeoutMs must be a positive finite number");
    }

    this.baseUrl = baseUrl;
    this.now = options.now ?? Date.now;
    // One queue per host, not per client: the new-release source and the
    // artist-genre sweep reach the same host, and MusicBrainz measures the rate
    // for the whole source address. A private throttle here would be the third
    // polite client that together looks like one impolite one.
    this.throttle =
      options.throttle instanceof SerialThrottle
        ? options.throttle
        : providerQueueFor(this.baseUrl, options.throttle);
    this.cache = new PayloadCache({
      ttlMs: cacheTtlMs,
      maxEntries: cacheMaxEntries,
      maxBytes: cacheMaxBytes,
      enabled: options.cache !== false,
      now: this.now,
      ...(options.cacheStore === undefined
        ? {}
        : {
            store: options.cacheStore,
            provider: this.id,
            ...(options.cacheStaleMaxAgeMs === undefined
              ? {}
              : { staleMaxAgeMs: options.cacheStaleMaxAgeMs }),
          }),
    });
    // No blind retries: MusicBrainz's pacing is the serial queue plus a
    // queue-wide defer when it asks for one, and a transport retry would
    // bypass both — hammering the host it is trying not to hammer.
    this.http = createHttpClient({
      baseUrl: this.baseUrl,
      headers: { accept: "application/json" },
      timeoutMs,
      retries: 0,
      fetch: options.fetch,
      now: this.now,
      userAgent,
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
    const kind = requireMusicKind(subject.kind);
    const providerId = requireProviderId(subject.providerId);
    const resolvedIncludes = resolveIncludes(kind, includes);
    const path = `${ENTITY_PATH[kind]}/${encodeURIComponent(providerId)}`;
    const key = cacheKey(path, resolvedIncludes);
    const params = new URLSearchParams();
    if (resolvedIncludes.length > 0) params.set("inc", resolvedIncludes.join("+"));

    const entry = await this.cachedPayload(key, () => this.fetchJson(path, params));
    try {
      return parseEntity(this.id, kind, entry.payload, entry.fetchedAtMs);
    } catch (error) {
      // A cached payload that cannot be parsed must not poison later calls.
      if (ProviderError.is(error) && error.kind === "invalid-response") {
        this.cache.forget(key);
      }
      throw error;
    }
  }

  async search(subjectKind: SubjectKind, query: SearchQuery): Promise<readonly ProviderCandidate[]> {
    if (!isSubjectKind(subjectKind)) throw new TypeError("kind is not a supported subject kind");
    if (query === null || typeof query !== "object") {
      throw new TypeError("query must be an object");
    }
    const kind = requireMusicKind(subjectKind);
    const clauses = buildSearchClauses(kind, query);
    if (clauses.length === 0) {
      throw new TypeError("a MusicBrainz search needs at least one of artist, title or releaseGroup");
    }
    const searchQuery = clauses.join(" AND ");
    const limit = normaliseLimit(query.limit);

    const load = () => {
      const params = new URLSearchParams();
      params.set("query", searchQuery);
      params.set("limit", String(limit));
      return this.fetchJson(ENTITY_PATH[kind], params);
    };
    // A ranking is reused for a shorter time than an entity, and never written
    // when the operator turned caching off.
    if (this.searchCacheTtlMs === 0) {
      const payload = await load();
      return parseSearchResults(this.id, kind, payload, limit, searchTerm(query.artist, "artist"));
    }
    const key = searchCacheKey(kind, searchQuery, limit);
    const entry = await this.cachedPayload(key, load, this.searchCacheTtlMs);
    try {
      return parseSearchResults(
        this.id,
        kind,
        entry.payload,
        limit,
        searchTerm(query.artist, "artist"),
      );
    } catch (error) {
      // A cached payload that cannot be parsed must not poison later calls.
      if (ProviderError.is(error) && error.kind === "invalid-response") {
        this.cache.forget(key);
      }
      throw error;
    }
  }

  async aliases(subjectKind: SubjectKind, providerId: string): Promise<readonly ProviderAlias[]> {
    if (!isSubjectKind(subjectKind)) throw new TypeError("kind is not a supported subject kind");
    const kind = requireMusicKind(subjectKind);
    const id = requireProviderId(providerId);
    // MusicBrainz exposes aliases for artists and works only; releases,
    // release groups and recordings have no alias sub-resource, so inventing
    // aliases from titles would corrupt identity.
    if (kind !== "artist" && kind !== "work") return [];

    const includes = ["aliases"] as const;
    const path = `${ENTITY_PATH[kind]}/${encodeURIComponent(id)}`;
    const key = cacheKey(path, includes);
    const params = new URLSearchParams();
    params.set("inc", includes.join("+"));
    const entry = await this.cachedPayload(key, () => this.fetchJson(path, params));
    try {
      return parseAliasPayload(entry.payload);
    } catch (error) {
      if (ProviderError.is(error) && error.kind === "invalid-response") {
        this.cache.forget(key);
      }
      throw error;
    }
  }

  private async cachedPayload(
    key: string,
    load: () => Promise<unknown>,
    ttlMs?: number,
  ): Promise<CachedPayload> {
    const cached = this.cache.read(key);
    if (cached !== null) return cached;
    const pending = this.inflight.get(key);
    if (pending !== undefined) return pending;

    const request = this.loadIntoCache(key, load, ttlMs).finally(() => {
      this.inflight.delete(key);
    });
    this.inflight.set(key, request);
    return request;
  }

  private async loadIntoCache(
    key: string,
    load: () => Promise<unknown>,
    ttlMs: number | undefined,
  ): Promise<CachedPayload> {
    try {
      const payload = await load();
      return this.cache.write(key, payload, this.now(), ttlMs);
    } catch (error) {
      // A payload that already answered this entity is a better answer than a
      // refusal from a busy host; the entry keeps its original fetch time.
      if (isProviderOutage(error)) {
        const stale = this.cache.readStale(key);
        if (stale !== null) return stale;
      }
      throw error;
    }
  }

  private async fetchJson(path: string, params: URLSearchParams): Promise<unknown> {
    return this.throttle.run(() => this.requestJson(path, params));
  }

  private async requestJson(path: string, params: URLSearchParams): Promise<unknown> {
    const query = new URLSearchParams(params);
    query.set("fmt", "json");
    const url = `${this.baseUrl}/${path}?${query.toString()}`;

    try {
      return await this.http.getJson(url);
    } catch (cause) {
      if (!HttpError.is(cause)) throw cause;
      throw this.translate(cause, path);
    }
  }

  /**
   * Record what kind of refusal this was, and say so in the error.
   *
   * The distinction `attributeRefusal` draws is the whole point of this method:
   * `throttled` is the provider telling us we were too fast, `degraded` is the
   * provider being unwell, and `blocked` is the address being refused. The three
   * arrive as the same `unavailable` or `rate-limited` over the wire, so without
   * this the operator cannot tell a pace they chose from an outage they did not.
   */
  private attribute(error: HttpError, path: string, cause: { cause: unknown }): ProviderError {
    const status = error.status;
    const retryAfterMs = error.retryAfterMs;
    const fault = blockReasonFor({
      kind: error.kind === "rate-limited" ? "rate-limited" : "unavailable",
      status,
      retryAfterMs,
    });
    // The queue pauses **first** and unconditionally. Pausing is what stops this
    // process asking again; persisting is what stops the *next* process asking
    // again. Reversing the two — as an earlier version did — meant a database
    // that could not take the row also silently dropped the in-memory pause, so
    // the client kept hammering the host it was trying not to hammer.
    const faultWaitMs =
      retryAfterMs !== null && retryAfterMs > 0
        ? retryAfterMs
        : fault === null
          ? 0
          : defaultBlockMs(fault);
    if (faultWaitMs > 0) this.throttle.defer(faultWaitMs);

    let pausedUntil: string | null = null;
    if (fault !== null) {
      try {
        const block = attributeRefusal(MUSICBRAINZ_PROVIDER_ID, {
          kind: error.kind === "rate-limited" ? "rate-limited" : "unavailable",
          status,
          retryAfterMs,
        });
        if (block !== null) pausedUntil = new Date(block.until).toISOString();
      } catch {
        // Recording a block is best-effort: a database that cannot take the row
        // must not turn a provider refusal into a crash. The pause above already
        // happened, so this process is still polite.
      }
    }

    const kind = error.kind === "rate-limited" ? "rate-limited" : "unavailable";
    const message =
      status === null
        ? // No HTTP status at all: the request never got an answer, so "unwell"
          // (a 5xx) or "refused this address" (a 403) would both be a lie.
          `MusicBrainz could not be reached for ${path}`
        : fault === "blocked"
          ? `MusicBrainz refused this address for ${path} (${status})`
          : fault === "degraded"
            ? `MusicBrainz is unwell for ${path} (${status})`
            : status >= 500
              ? // A 5xx carrying Retry-After is the service saying "busy", not
                // an accusation that the caller asked too often. Blaming the
                // operator's pace sends them tuning a number that is fine.
                `MusicBrainz is busy for ${path} (${status}); it asked to wait`
              : `MusicBrainz rate-limited ${path}`;
    return new ProviderError(kind, message, {
      ...cause,
      status,
      retryAfterMs,
      fault,
      pausedUntil,
    });
  }

  /**
   * The transport vocabulary into the provider one. Two rules are the
   * provider's, not the transport's: a 404 is a `missing` fact, and 503 is how
   * MusicBrainz throttles, so a `Retry-After` defers the whole queue and not
   * just the call that saw it.
   */
  private translate(error: HttpError, path: string): ProviderError {
    const status = error.status;
    const cause = { cause: error };

    if (error.kind === "auth") {
      return new ProviderError("auth", `MusicBrainz refused the request for ${path}`, {
        ...cause,
        status,
      });
    }
    // A rate limit or an outage is the only pair that needs attribution: both
    // mean "come back later", and only one of them means we were too fast.
    if (error.kind === "rate-limited" || error.kind === "unreachable") {
      return this.attribute(error, path, cause);
    }
    if (status === 404 || status === 410) {
      return new ProviderError("missing", `MusicBrainz has no ${path}`, {
        ...cause,
        status,
      });
    }
    if (error.kind === "unsupported" || error.kind === "blocked-host") {
      // The URL never became a request this client may make: that is a broken
      // baseUrl, not a provider outage.
      return new ProviderError(
        "unavailable",
        `MusicBrainz request for ${path} was refused by the transport`,
        { ...cause, status },
      );
    }
    return new ProviderError(
      "invalid-response",
      `MusicBrainz returned a payload for ${path} that cannot be used`,
      { ...cause, status },
    );
  }
}
