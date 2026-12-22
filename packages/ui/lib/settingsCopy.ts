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
    subtitle:
      "Language on media titles and request pacing for every TMDB lookup and shelf. The dashboard interface stays English and release searches always use the original title.",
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
  "discover.language": "Language on media titles",
  "discover.display_original_titles": "Display original titles",
  "discover.tmdb_request_interval_ms": "TMDB request spacing",
  "discover.shelf_size": "Discover shelf preview size",
  "discover.snapshot_ttl_ms": "Shelf cache lifetime",
  "discover.tv_want": "TV Want default",
  "discover.new_series_days": "New series window",
});

/**
 * Search vocabulary for a setting: the words an operator is likely to use,
 * beside the label and help text the server already publishes. Kept here so
 * the search haystack has one home and no component invents its own synonyms.
 */
const KEYWORD_PREFIXES: readonly { readonly prefix: string; readonly words: string }[] = [
  { prefix: "general.", words: "instance name address url timezone zone clock server" },
  { prefix: "auth.", words: "token password login sign-in security guard access" },
  { prefix: "logs.", words: "logging log debug level retention rotate" },
  { prefix: "metrics.", words: "prometheus scrape metrics" },
  { prefix: "plugins.", words: "plugin host process timeout restart" },
  { prefix: "downloads.", words: "torrent usenet client stall retry seed ratio give up" },
  { prefix: "acquisition.", words: "approval grab limit auto acquire" },
  { prefix: "import.", words: "download folder library root move symlink upgrade import" },
  { prefix: "jobs.", words: "schedule scheduled job job cron interval task" },
  { prefix: "indexers.", words: "tracker indexer site torznab newznab" },
  { prefix: "search.", words: "search tracker query timeout concurrency" },
  { prefix: "tmdb.", words: "tmdb metadata language" },
  { prefix: "lookups.", words: "api key credential tmdb omdb fanart acoustid opensubtitles musicbrainz" },
  { prefix: "subtitles.", words: "subtitle subtitles caption captions language opensubtitles" },
  { prefix: "integrations.", words: "plex jellyfin emby media server integration" },
  { prefix: "discovery.", words: "network scan hosts lan discovery device" },
  { prefix: "notifications.", words: "webhook alerts notify notification" },
  { prefix: "artwork.", words: "poster cover artwork image cache" },
  { prefix: "playlists.", words: "playlist media server music" },
  { prefix: "discover.", words: "shelves tmdb region language media titles original title display cache discover" },
  { prefix: "radio.", words: "radio station airplay plays" },
  { prefix: "taste.", words: "preference preference genres artist seed block" },
  { prefix: "wanted.", words: "wanted caps limits" },
  { prefix: "weights.", words: "score scoring weight rank" },
  { prefix: "media.", words: "library quality naming template type" },
];

const KEYWORD_KEYS: Readonly<Record<string, string>> = {
  "library.write_metadata": "nfo json artwork write metadata folder",
  "general.timezone": "timezone zone clock time",
  "music.write_tags": "tag tags write music metadata",
};

export function keywordsFor(key: string, group: string): string {
  const words: string[] = [KEYWORD_KEYS[key] ?? ""];
  for (const rule of KEYWORD_PREFIXES) {
    if (key.startsWith(rule.prefix)) words.push(rule.words);
  }
  if (key.includes(".library_root")) words.push("folder path root music movies tv library");
  if (key.includes(".quality.")) words.push("resolution bitrate profile ceiling cutoff upgrade");
  if (key.includes(".naming.")) words.push("rename template filename folder");
  if (key.includes(".wanted.")) words.push("wanted caps limits per day total run");
  if (key.includes(".metadata.") || key.includes(".artwork.")) {
    words.push("metadata artwork nfo json write tags");
  }
  if (group === "scoring") words.push("score scoring weight rank threshold");
  return words.filter((part) => part.length > 0).join(" ");
}
