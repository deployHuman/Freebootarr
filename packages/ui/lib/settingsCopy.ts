/**
 * Human-facing labels and subtitles for settings groups whose stored key
 * prefix no longer describes every consumer.
 *
 * Kept in one table so the category rail, the card heading and the filter
 * cannot drift from one another, and so the settings page never restates the
 * same wording in two branches.
 */

export const SETTINGS_GROUP_IDS = {
  tmdb: "tmdb",
  discover: "discover",
  tvWant: "tv_want",
  networkDiscovery: "discovery",
  playlists: "playlists",
  subtitles: "subtitles",
} as const;

export const SETTINGS_GROUP_COPY: Readonly<
  Record<string, { readonly title: string; readonly subtitle: string }>
> = Object.freeze({
  [SETTINGS_GROUP_IDS.tmdb]: {
    title: "TMDB",
    subtitle: "Language and request pacing for every TMDB lookup and shelf.",
  },
  [SETTINGS_GROUP_IDS.discover]: {
    title: "Discover shelves",
    subtitle:
      "Region, shelf size and cache for movie and TV shelves in Discover; shelf size also caps music recommendations.",
  },
  [SETTINGS_GROUP_IDS.tvWant]: {
    title: "TV Want",
    subtitle:
      "What Want does for a TV show by default: the latest aired season, or every aired season.",
  },
  [SETTINGS_GROUP_IDS.networkDiscovery]: {
    title: "Network discovery",
    subtitle: "Caps on the network scan used to find servers and devices.",
  },
  [SETTINGS_GROUP_IDS.playlists]: {
    title: "Media server playlists",
    subtitle:
      "Playlists kept in step with the music Freebootarr imported: one rolling New this month list and a monthly Discovery playlist.",
  },
  [SETTINGS_GROUP_IDS.subtitles]: {
    title: "Subtitles",
    subtitle: "Provider order, subtitle languages and automatic sidecar fetching after import.",
  },
});

export const DISCOVER_SETTING_LABELS: Readonly<Record<string, string>> = Object.freeze({
  "discover.region": "Release region",
  "discover.language": "TMDB language",
  "discover.tmdb_request_interval_ms": "TMDB request spacing",
  "discover.shelf_size": "Discover shelf preview size",
  "discover.snapshot_ttl_ms": "Shelf cache lifetime",
  "discover.tv_want": "TV Want default",
  "discover.new_series_days": "New series window",
});
