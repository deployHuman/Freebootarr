/**
 * Discovery defaults, taken from the production generator this project
 * replaces.
 *
 * They live beside the speced config groups but are not one: a spec holds one
 * number, boolean, enum or text value, while the discovery pipeline needs
 * lists (release types, genre queries, chart genres) and nested maps. The
 * values are the ones the deployed job ran with, so an untouched install
 * behaves like the thing it replaces.
 *
 * The taste itself is not here. `preferred_genres`, the genre lists, the saved
 * seed/blocked artists (their own table), the weights, `lookback_days`,
 * `max_subjects` and the radio settings are operator settings; this module
 * holds only the pipeline's own defaults, which the composition passes to a
 * source. A source takes options and never reads this module itself.
 */

/**
 * MusicBrainz wants a contact in the User-Agent, and every feed sees the same
 * product token. One string, so an operator cannot end up with two.
 */
export const DISCOVERY_USER_AGENT =
  "Freebootarr/0.1 (https://github.com/deployHuman/Freebootarr)";

export interface DiscoverySourceFlags {
  /** ListenBrainz fresh releases: one request answers "what came out this week". */
  readonly listenbrainzFresh: boolean;
  /**
   * MusicBrainz release-group search. Off in production because the search
   * cluster was shedding load; the genre queries still work when it is on.
   */
  readonly musicbrainzSearch: boolean;
}

export interface DiscoveryCharts {
  readonly enabled: boolean;
  readonly appleCountries: readonly string[];
  readonly appleEntries: number;
  readonly deezer: boolean;
  readonly deezerEntries: number;
  /** Deezer album-chart genre ids; the label map lives beside them. */
  readonly deezerGenres: readonly number[];
  /** MusicBrainz lookups per run for chart artists we do not own. */
  readonly maxResolve: number;
}

export interface DiscoveryPopularity {
  readonly listenbrainzRange: "week" | "month" | "year" | "all_time";
  readonly listenbrainzCount: number;
  /** When true, only artists that appear on the sitewide chart are considered. */
  readonly require: boolean;
}

export interface DiscoveryRadio {
  /** How far back one playlist read counts plays. */
  readonly hours: number;
  /** How many days the in-memory station history spans. */
  readonly historyDays: number;
}

export interface DiscoveryDefaults {
  readonly lookbackDays: number;
  readonly releaseTypes: readonly string[];
  readonly discoverySources: DiscoverySourceFlags;
  readonly maxReleasePages: number;
  readonly excludeSecondaryTypes: readonly string[];
  readonly genreQueries: readonly string[];
  readonly charts: DiscoveryCharts;
  readonly popularity: DiscoveryPopularity;
  readonly radio: DiscoveryRadio;
  readonly tagCacheDays: number;
  readonly minScore: number;
  readonly maxArtists: number;
  readonly maxPerSource: number;
  readonly maxTagLookups: number;
  readonly minTagCoverage: number;
  readonly tagLookupBreaker: number;
  readonly playlistLookbackDays: number;
  readonly allowEmptyList: boolean;
  /** Monitoring and Lidarr-list behaviour, kept for the replacement's parity. */
  readonly enforceMonitoringMaxAgeHours: number;
  readonly searchNewReleases: boolean;
  readonly monitorCascadeSettleSeconds: number;
  readonly syncImportList: boolean;
  readonly importListName: string;
  readonly importListWaitSeconds: number;
}

export const DISCOVERY_DEFAULTS: DiscoveryDefaults = Object.freeze({
  lookbackDays: 7,
  releaseTypes: Object.freeze(["album", "ep"]),
  discoverySources: Object.freeze({
    listenbrainzFresh: true,
    musicbrainzSearch: false,
  }),
  // MusicBrainz search is capped at 100 per page and rejects offset >= 500.
  maxReleasePages: 5,
  // Reissues, live albums and compilations are not new material.
  excludeSecondaryTypes: Object.freeze([
    "compilation",
    "live",
    "remix",
    "demo",
    "mixtape/street",
    "dj-mix",
    "interview",
    "audiobook",
    "spokenword",
  ]),
  genreQueries: Object.freeze([
    "metal",
    "heavy metal",
    "power metal",
    "symphonic metal",
    "melodic death metal",
    "death metal",
    "thrash metal",
    "progressive metal",
    "metalcore",
    "folk metal",
    "gothic metal",
    "rock",
    "hard rock",
    "alternative rock",
    "progressive rock",
    "punk",
    "trance",
    "progressive trance",
    "psytrance",
  ]),
  charts: Object.freeze({
    enabled: true,
    appleCountries: Object.freeze(["se", "gb"]),
    appleEntries: 50,
    deezer: true,
    deezerEntries: 50,
    deezerGenres: Object.freeze([464, 152, 85, 106, 113, 116, 132, 165, 169, 153, 466]),
    maxResolve: 30,
  }),
  popularity: Object.freeze({
    listenbrainzRange: "week",
    listenbrainzCount: 1_000,
    require: false,
  }),
  radio: Object.freeze({
    hours: 24,
    historyDays: 7,
  }),
  tagCacheDays: 30,
  minScore: 0.15,
  maxArtists: 25,
  maxPerSource: 12,
  maxTagLookups: 120,
  minTagCoverage: 0.1,
  tagLookupBreaker: 8,
  playlistLookbackDays: 60,
  allowEmptyList: false,
  enforceMonitoringMaxAgeHours: 48,
  searchNewReleases: true,
  monitorCascadeSettleSeconds: 10,
  syncImportList: true,
  importListName: "New music discovery",
  importListWaitSeconds: 300,
});

/** Deezer chart genre names, from the deployed chart configuration. */
export const DEEZER_GENRE_LABELS: Readonly<Record<number, string>> = Object.freeze({
  464: "Metal",
  152: "Rock",
  85: "Alternative",
  106: "Electro",
  113: "Dance",
  116: "Rap",
  132: "Pop",
  165: "R&B",
  169: "Soul & Funk",
  153: "Blues",
  466: "Folk",
});
