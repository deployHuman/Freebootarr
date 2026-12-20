/**
 * The MusicBrainz adapter's constants, include sets and options contract.
 *
 * Kept apart from the provider facade so parsing and transport share one home
 * for the kind tables and the include vocabulary.
 */

import type { PayloadCacheStore } from "../cache.js";
import { DEFAULT_PAYLOAD_CACHE_MAX_ENTRIES } from "../cache.js";
import type { SerialThrottle, SerialThrottleOptions } from "../throttle.js";
import type { SubjectKind } from "../types.js";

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
export const MUSICBRAINZ_KINDS = [
  "artist",
  "release-group",
  "release",
  "recording",
  "work",
] as const;
export type MusicBrainzKind = (typeof MUSICBRAINZ_KINDS)[number];

export const ENTITY_PATH: Readonly<Record<MusicBrainzKind, string>> = {
  artist: "artist",
  "release-group": "release-group",
  release: "release",
  recording: "recording",
  work: "work",
};

export const SEARCH_RESULT_KEY: Readonly<Record<MusicBrainzKind, string>> = {
  artist: "artists",
  "release-group": "release-groups",
  release: "releases",
  recording: "recordings",
  work: "works",
};

export const SEARCH_TITLE_FIELD: Readonly<Record<MusicBrainzKind, string>> = {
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
