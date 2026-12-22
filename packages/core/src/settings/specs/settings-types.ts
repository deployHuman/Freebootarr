/** The whole settings-tree shape: every top-level group and its leaf types. */

import type {
  MediaSettings,
  MusicArtworkSettings,
  MusicMetadataSettings,
} from "./media-types.js";

export interface Settings {
  weights: Record<string, number>;
  min_score: number;
  lookback_days: number;
  max_subjects: number;
  preferred_genres: Record<string, number>;
  general: {
    instance_name: string;
    base_url: string;
    timezone: string;
  };
  /**
   * The media namespace: `media.<type>.` is a prefix in this one store, not a
   * second store. Every type carries at least its switch, and a scoped leaf is
   * declared literally here so `leafKeys()` publishes the full dotted key —
   * `configGroups()` strips one segment and would mangle a nested projection.
   * Absent rows mean the default, so an install an operator never touches runs
   * every media type exactly as it did before the namespace existed.
   */
  media: {
    music: Omit<MediaSettings, "metadata" | "artwork"> & {
      /** Whether the scheduled music discovery job may add new releases to Wanted. */
      discover: boolean;
      metadata: MusicMetadataSettings;
      artwork: MusicArtworkSettings;
    };
    movie: MediaSettings;
    tv: MediaSettings;
  };
  /**
   * One webhook is a leaf, not a collection: a second endpoint would need the
   * collection shape this store does not have yet. A blank URL is "off", and
   * the event list is the subscription — both are read fresh by every poll.
   */
  notifications: {
    webhook_url: string;
    events: string[];
  };
  subtitles: {
    enabled: boolean;
    auto_fetch: boolean;
    write: boolean;
    providers: string[];
    languages: string[];
    hearing_impaired: "avoid" | "allow" | "prefer";
    forced: "avoid" | "allow" | "prefer";
    include_machine_translated: boolean;
    include_ai_translated: boolean;
    request_interval_ms: number;
    max_bytes: number;
    max_per_run: number;
    search_limit: number;
    min_score: number;
  };
  /** Genres with no weight of their own; excluded genres are removed outright. */
  extra_genres: string[];
  exclude_genres: string[];
  /** Depth of one genre in a discovery pass; the tail is recorded, not published. */
  genre_top_n: number;
  radio: {
    stations: string[];
    station_labels: Record<string, string>;
    country: string;
    language: string;
    min_plays: number;
  };
  /**
   * The generated scheduler leaves: `jobs.<token>_enabled` and, for an
   * interval job, `jobs.<token>_interval_seconds`. A record rather than a
   * literal because the job registry, not this interface, is the list of jobs.
   */
  jobs: Record<string, boolean | number>;
  indexers: {
    request_timeout_seconds: number;
    retry_count: number;
    minimum_seeders: number;
    prefer_protocol: "torrent" | "usenet" | "any";
  };
  downloads: {
    attempts: number;
    stall_hours: number;
    fail_hours: number;
    seed_goal_ratio: number;
    delete_files_after_import: boolean;
  };
  import: {
    download_root: string;
    library_root: string;
    mode: "dry-run" | "apply";
    allow_move: boolean;
    allow_symlink_source: boolean;
    /** Replacing a file already in the library is opt-in, like every write. */
    allow_upgrades: boolean;
    /** Match finished client downloads without an approved grab to wanted items. */
    match_outside_downloads: boolean;
  };
  /**
   * Importing an existing library: the scan's caps, the fingerprint rung and
   * the naming template. The template leaves are settings because a path shape
   * is a person's choice; the scan caps are settings because a large library
   * and a small one want different bounds.
   */
  /** The setup wizard's own bounds, owned by `config/`. */
  setup: {
    folder_timeout_ms: number;
    folder_max_entries: number;
  };
  library: {
    max_files: number;
    max_depth: number;
    time_budget_ms: number;
    /** Files one scan reads at once; also the bound organise plans at. */
    read_concurrency: number;
    /** Longest a scan defers to a person's request before carrying on. */
    foreground_resume_ms: number;
    lookup_budget: number;
    lookup_candidates: number;
    track_duration_tolerance_ms: number;
    /** Files one scan identifies and records before it reports progress. */
    scan_batch_size: number;
    fingerprint: boolean;
    fingerprint_command: string;
    fingerprint_timeout_ms: number;
    fingerprint_max_per_group: number;
    acoustid_min_score: number;
    fingerprint_cache_days: number;
    /** Optional read-only identity source: a running Lidarr's own record, over its API. */
    lidarr_url: string;
    lidarr_api_key: string;
    lidarr_concurrency: number;
    lidarr_max_artists: number;
    /** The opt-in switch for writing NFO files and artwork into the library. */
    write_metadata: boolean;
    metadata_write_limit: number;
    /** Most actor headshots one title downloads into the library root's `.actors` folder. */
    cast_image_limit: number;
  };
  logs: {
    level: "trace" | "debug" | "info" | "warn" | "error" | "fatal";
    retention_days: number;
    max_rows: number;
    flush_interval_ms: number;
    file_enabled: boolean;
    file_max_mb: number;
    file_max_files: number;
    file_rotate_days: number;
    file_retention_days: number;
  };
  search: {
    concurrency: number;
    per_indexer_timeout_ms: number;
    deadline_ms: number;
  };
  auth: {
    enabled: boolean;
    last_used_coalesce_ms: number;
  };
  /** The scrape endpoint's opt-in switch. */
  metrics: {
    enabled: boolean;
  };
  /** The tag writer's opt-in switch; off means a repair can be previewed only. */
  music: {
    write_tags: boolean;
  };
  /** What a grab must prove, and how often one may happen. */
  acquisition: {
    require_approval: boolean;
    grab_limit: number;
    grab_window_minutes: number;
    /** Automatic wanted -> search -> grab bounds. */
    auto: {
      max_items_per_run: number;
      max_grabs_per_run: number;
      search_limit: number;
      retry_after_hours: number;
    };
  };
  /**
   * The plugin host's lifecycle bounds. A plugin is a child process, so every
   * one of these is a way a bad plugin could hang the service if it were fixed
   * in code.
   */
  plugins: {
    ready_timeout_ms: number;
    request_timeout_ms: number;
    max_in_flight: number;
    restart_window_ms: number;
    restart_delay_ms: number;
    stop_grace_ms: number;
  };
  /**
   * Network discovery caps. Settings because a large house and a single machine
   * want different host counts; never request parameters, because a scan a body
   * can widen is a scan that will be.
   */
  discovery: {
    max_hosts: number;
    max_targets: number;
    concurrency: number;
    timeout_ms: number;
    port_ms: number;
    probes: number;
    per_host: number;
    backend: "connect" | "naabu";
    scan_type: "connect" | "syn";
    naabu_path: string;
    naabu_rate: number;
    naabu_retries: number;
  };
  /** Screen discovery shelves and the default shape of a TV Want. */
  discover: {
    region: string;
    language: string;
    display_original_titles: boolean;
    tmdb_request_interval_ms: number;
    shelf_size: number;
    snapshot_ttl_ms: number;
    tv_want: "latest" | "all";
    new_series_days: number;
  };
  /**
   * The artwork cache's own bounds: one image, one run, the directory and its
   * retention. The directory itself is deployment topology and comes from
   * `FREEBOOTARR_ARTWORK_DIR`, like the state directory.
   */
  artwork: {
    enabled: boolean;
    max_image_mb: number;
    max_total_mb: number;
    retention_days: number;
    fetch_timeout_ms: number;
    max_per_run: number;
  };
  /**
   * Recovery copies made before a disk write: tag-repair backups and upgrade
   * holds. One retention policy, edited from the Recovery settings pane.
   */
  recovery: {
    retention_days: number;
  };
  /** How long event rows are kept, edited from the Event log settings pane. */
  events: {
    retention_days: number;
  };
  /** Media-server playlists kept in step with Freebootarr imports; bounds live in `config/`. */
  playlists: {
    enabled: boolean;
    new_this_month_enabled: boolean;
    new_this_month_name: string;
    discovery_enabled: boolean;
    discovery_name_template: string;
    retention_months: number;
  };
  /** Media-server search/refresh bounds and Plex's client identity. */
  integrations: {
    search_limit: number;
    search_limit_max: number;
    refresh_max_sections: number;
    plex_product: string;
    plex_version: string;
    plex_platform: string;
    plex_client_identifier_prefix: string;
  };
  /**
   * The online metadata keys a person supplies. A stored row outranks the
   * environment variable of the same name; the environment remains the
   * bootstrap fallback for a container that never opened the wizard.
   *
   * The MusicBrainz contact is deliberately absent: it identifies the program,
   * not the operator, so the resolver supplies the project's own address and
   * there is nothing here to edit.
   */
  lookups: {
    tmdb_api_key: string;
    omdb_api_key: string;
    fanarttv_api_key: string;
    acoustid_api_key: string;
    /** Base address of the MusicBrainz web service; blank uses the official host. */
    musicbrainz_base_url: string;
    /** OpenSubtitles.com application API key. */
    opensubtitles_api_key: string;
    /** Optional OpenSubtitles account; raises the daily download quota. */
    opensubtitles_username: string;
    opensubtitles_password: string;
  };
}
