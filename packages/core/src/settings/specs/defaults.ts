/** Default values, config projections and exported key lists. */

import { configDefaults } from "../../config/index.js";
import { DEFAULT_WEIGHTS, type MediaType } from "../../domain.js";
import { JOB_FAILED_EVENT } from "../../jobs/types.js";
import type { Settings } from "./settings-types.js";

/**
 * The operating groups are owned by `config/`: their default values are not
 * restated here, because two copies of a number drift and the copy that wins is
 * whichever one the reader did not check. `configGroups` projects the flat
 * `configDefaults()` map back into the nested shape the settings store expects,
 * so a group added to config appears here without a second edit.
 */

type ConfigOwnedGroup =
  | "general"
  | "jobs"
  | "indexers"
  | "downloads"
  | "import"
  | "logs"
  | "search"
  | "auth"
  | "metrics"
  | "acquisition"
  | "plugins"
  | "discovery"
  | "discover"
  | "integrations"
  | "artwork"
  | "recovery"
  | "events"
  | "playlists"
  | "music"
  | "setup"
  | "subtitles";

function configGroups<const K extends ConfigOwnedGroup>(
  prefixes: readonly K[],
): Pick<Settings, K> {
  const flat = configDefaults();
  const out: Record<string, Record<string, unknown>> = {};
  for (const prefix of prefixes) {
    const group: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(flat)) {
      if (key.startsWith(`${prefix}.`)) group[key.slice(prefix.length + 1)] = value;
    }
    out[prefix] = group;
  }
  return out as unknown as Pick<Settings, K>;
}

/**
 * The library group is config-owned; the four hidden Lidarr import leaves are
 * settings-owned secrets and bounds edited on Scan & import, so they live in
 * DEFAULTS beside the config projection rather than in a second config block.
 */
function configLibrary(): Settings["library"] {
  const flat = configDefaults();
  const group: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(flat)) {
    if (key.startsWith("library.")) group[key.slice("library.".length)] = value;
  }
  return group as unknown as Settings["library"];
}

const CONFIG_LIBRARY = configLibrary();
const ACQUISITION_DEFAULTS = configGroups(["acquisition"]).acquisition;
const SUBTITLES_DEFAULTS = configGroups(["subtitles"]).subtitles;

export const DEFAULTS: Settings = {
  weights: { ...DEFAULT_WEIGHTS },
  min_score: 0.15,
  lookback_days: 7,
  max_subjects: 25,
  preferred_genres: { melodic: 6.0, symphonic: 6.0, gothic: 5.0 },
  extra_genres: [],
  exclude_genres: [],
  genre_top_n: 40,
  radio: {
    stations: [],
    station_labels: {},
    country: "",
    language: "",
    min_plays: 1,
  },
  // Literal, not projected from `config/`: these are settings-owned leaves.
  media: {
    music: {
      enabled: true,
      discover: true,
      acquire: true,
      wanted: { max_per_day: 25, max_total: 200, max_per_run: 5 },
      edition_outranks_bitrate: false,
      library_root: "",
      quality: { profile: "any", ceiling: "any", cutoff: "none", upgrade_allowed: true },
      naming: {
        template: "[{disc:02}-]{track:02} - {title}.{ext}",
        folder_template: "{albumartist}/{release} ({year})",
      },
      indexers: { categories: [], tiers: [] },
      metadata: {
        mode: "overwrite",
        nfo: true,
        json: true,
        tag_fields: { basic: true, ids: true, release_details: true },
      },
      artwork: { write: true, format: "jpeg", size: "1200", filename: "cover" },
    },
    movie: {
      enabled: true,
      acquire: true,
      wanted: { max_per_day: 0, max_total: 0, max_per_run: 0 },
      edition_outranks_bitrate: false,
      library_root: "",
      quality: { profile: "any", ceiling: "any", cutoff: "none", upgrade_allowed: true },
      naming: {
        template: "{title} ({year}) - {quality}.{ext}",
        folder_template: "{title} ({year})",
      },
      indexers: { categories: [], tiers: [] },
      metadata: {
        mode: "overwrite",
        nfo: true,
        json: false,
        layout: "kodi-jellyfin",
        cast_images: "local",
        cast_images_path: "",
      },
      artwork: { write: true },
    },
    tv: {
      enabled: true,
      acquire: true,
      wanted: { max_per_day: 0, max_total: 0, max_per_run: 0 },
      edition_outranks_bitrate: false,
      library_root: "",
      quality: { profile: "any", ceiling: "any", cutoff: "none", upgrade_allowed: true },
      naming: {
        template: "{series} - S{season:02}E{episode:02}[ - {quality}].{ext}",
        folder_template: "{series}[ ({year})]/Season {season:02}",
      },
      indexers: { categories: [], tiers: [] },
      metadata: {
        mode: "overwrite",
        nfo: true,
        json: false,
        layout: "kodi-jellyfin",
        cast_images: "local",
        cast_images_path: "",
      },
      artwork: { write: true },
    },
  },
  notifications: {
    webhook_url: "",
    // A failed scheduled attempt is the one event a person cannot infer from a
    // page they did not open; everything else stays opt-in.
    events: [JOB_FAILED_EVENT],
  },
  lookups: {
    tmdb_api_key: "",
    omdb_api_key: "",
    fanarttv_api_key: "",
    acoustid_api_key: "",
    musicbrainz_base_url: "",
    opensubtitles_api_key: "",
    opensubtitles_username: "",
    opensubtitles_password: "",
  },
  library: {
    ...CONFIG_LIBRARY,
    lidarr_url: "",
    lidarr_api_key: "",
    lidarr_concurrency: 4,
    lidarr_max_artists: 2_000,
  },
  acquisition: {
    require_approval: ACQUISITION_DEFAULTS.require_approval,
    grab_limit: ACQUISITION_DEFAULTS.grab_limit,
    grab_window_minutes: ACQUISITION_DEFAULTS.grab_window_minutes,
    auto: {
      max_items_per_run: 10,
      max_grabs_per_run: 5,
      search_limit: 25,
      retry_after_hours: 6,
    },
  },
  ...configGroups([
    "general",
    "jobs",
    "indexers",
    "downloads",
    "import",
    "logs",
    "search",
    "auth",
    "metrics",
    "plugins",
    "discovery",
    "discover",
    "integrations",
    "artwork",
    "recovery",
    "events",
    "playlists",
    "music",
    "setup",
  ]),
  subtitles: {
    ...SUBTITLES_DEFAULTS,
    providers: ["opensubtitles"],
    languages: [],
  },
};

/**
 * Every leaf below `media.<type>`, in nested-object notation.
 *
 * Music carries artwork leaves that films and TV do not, so the list is built
 * from the type's own default block rather than restating one shared shape.
 */
export function mediaLeafPathsFor(type: MediaType): readonly string[] {
  const out: string[] = [];
  const collect = (value: unknown, prefix: string): void => {
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      for (const [key, child] of Object.entries(value)) {
        collect(child, prefix.length === 0 ? key : `${prefix}.${key}`);
      }
      return;
    }
    if (prefix.length > 0) out.push(prefix);
  };
  collect(DEFAULTS.media[type], "");
  return out;
}

export const TOP_LEVEL_KEYS: readonly string[] = Object.keys(DEFAULTS);

export const RADIO_KEYS: readonly string[] = [
  "stations",
  "station_labels",
  "country",
  "language",
  "min_plays",
];

export const NOTIFICATION_KEYS: readonly string[] = Object.keys(DEFAULTS.notifications);

/**
 * A subscription cap, not a preference: the dispatcher puts the list into one
 * `IN (...)` clause, and an unbounded list is both a slow query and a UI that
 * cannot be read. 200 named event types is far past any honest use.
 */
export const MAX_NOTIFICATION_EVENT_TYPES = 200;

export const INDEXER_KEYS: readonly string[] = Object.keys(DEFAULTS.indexers);

export const DOWNLOAD_KEYS: readonly string[] = Object.keys(DEFAULTS.downloads);

export const IMPORT_KEYS: readonly string[] = Object.keys(DEFAULTS.import);

export const LOG_KEYS: readonly string[] = Object.keys(DEFAULTS.logs);

export const SUBTITLES_KEYS: readonly string[] = Object.keys(DEFAULTS.subtitles);

export const WEIGHT_KEYS: readonly string[] = Object.keys(DEFAULT_WEIGHTS);

