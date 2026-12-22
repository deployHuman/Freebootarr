/** Operator-facing help text for the leaves that are not declared in a spec entry. */

export const HELP: Record<string, string> = {
  "weights.chart": "Weight for chart position; raise it to favour mainstream releases.",
  "weights.relevance": "Weight for genre and tag match against preferred_genres.",
  "weights.popularity": "Weight for provider popularity signals.",
  "weights.recency": "Weight for release-date recency; older releases score lower.",
  "weights.radio": "Weight for radio-play evidence.",
  min_score: "Candidates scoring below this floor are recorded but never published.",
  lookback_days: "How many days back a run looks for new releases.",
  max_subjects: "Maximum number of artists or subjects a single run considers.",
  preferred_genres: "Genre multipliers; the whole map is replaced on write, never merged.",
  extra_genres: "Genres added beside the weighted map. An extra starts at weight 1.0 until it is given one.",
  exclude_genres: "Genres removed from the taste entirely, whatever the map or the extra list says.",
  genre_top_n: "How many titles a genre sweep reads per genre before moving on; the tail is recorded, not published.",
  "radio.stations":
    "Selected radio station references, each shaped source:id (for example sr:164 or radio-browser:<stationuuid>). Pick stations in Settings → Music → Taste & radio; an empty list turns radio evidence off.",
  "radio.station_labels":
    "Last known display name per selected station reference; kept in sync by the picker so selected stations render when a directory is unavailable.",
  "radio.country":
    "Two-letter country used to suggest stations in the radio picker; blank falls back to Discover → Region.",
  "radio.language":
    "Language used to suggest stations in the radio picker. Blank follows your browser language; it does not change the dashboard interface or indexer searches.",
  "radio.min_plays":
    "Minimum plays for an artist across the selected stations in the radio window before airplay counts as evidence.",
  "lookups.tmdb_api_key":
    "TMDb v3 API key, from TMDb → Settings → API. Stored write-only; the API, events and exports never echo it.",
  "lookups.omdb_api_key":
    "Optional operator OMDb key for additional Discover ratings. Stored write-only and never returned.",
  "lookups.acoustid_api_key":
    "AcoustID application key. Stored write-only; with fpcalc it switches the fingerprint rung on.",
  "lookups.musicbrainz_base_url":
    "Base URL of the MusicBrainz web service. Blank uses the official host; a mirror or proxy is accepted.",
  "lookups.opensubtitles_api_key":
    "OpenSubtitles.com application API key. Stored write-only; the subtitle lookup reports unavailable without it.",
  "lookups.opensubtitles_username":
    "Optional OpenSubtitles.com account username for a higher daily download quota.",
  "lookups.opensubtitles_password":
    "Optional OpenSubtitles.com account password. Stored write-only and encrypted at rest.",
  "subtitles.providers":
    "Subtitle providers to try in order. An empty list uses the built-in order; unconfigured providers are skipped.",
  "subtitles.languages":
    "Ordered subtitle languages such as en or sv-SE. Empty follows the language on media titles without its region. This controls subtitle files only; it does not change the dashboard interface or indexer searches.",
  "indexers.request_timeout_seconds": "How long one indexer request may run before it is treated as unavailable.",
  "indexers.retry_count": "Retries for an idempotent indexer read; a grab is never retried blind.",
  "indexers.minimum_seeders": "A torrent below this seeder count is rejected before ranking.",
  "indexers.prefer_protocol": "Preferred protocol when two candidates are otherwise equal.",
  "downloads.attempts": "How many clients one grab may try before the slot needs a decision.",
  "downloads.stall_hours": "No progress for this long marks a download stalled.",
  "downloads.fail_hours": "A stalled download fails after this long; the release is not turned down.",
  "downloads.seed_goal_ratio": "Ratio a torrent must reach before it may be removed.",
  "downloads.delete_files_after_import": "Delete the download's files once import commits. Off by default.",
  "import.mode": "Dry-run plans and reports without touching disk. Apply is explicit.",
  "import.allow_move": "Allow moving instead of linking, when the client's files may be taken.",
  "import.allow_symlink_source": "Accept a symlinked source; refused by default.",
  "import.allow_upgrades":
    "Replace a file already in the library when a strictly better release arrives. Off by default: the old copy is held, never deleted, but a replacement is still a write.",
  "logs.level": "Records below this level are dropped before a stack is captured.",
  "logs.retention_days": "Diagnostic rows older than this are pruned; the record and events are never touched.",
  "logs.max_rows": "Hard row cap for diagnostics; the oldest rows go first.",
  "logs.flush_interval_ms": "How often buffered records are written in one transaction.",
  "logs.file_enabled": "Also write JSONL beside the database, for when the database is the thing that failed.",
  "logs.file_max_mb": "Rotate the JSONL file at this size.",
  "logs.file_max_files": "How many rotated archives to keep; the retention days may prune sooner.",
  "logs.file_rotate_days": "Close a live JSONL file into a dated gzip archive after this many days.",
  "logs.file_retention_days": "Delete a rotated gzip archive after this many days.",
};
