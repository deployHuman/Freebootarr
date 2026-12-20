import { num, bool, textOf, scopedTo, inGroup, hiddenFromSettings } from "./spec.js";

/**
 * Importing an existing library: the scan's bounds and the fingerprint rung.
 *
 * A library can be two hundred thousand files, so every scan number is a cap
 * rather than a preference. Naming templates are per media type and live in
 * the `media.<type>.naming.*` settings.
 */
export const library = Object.freeze({
  maxFiles: hiddenFromSettings(
    num(
      "library.max_files",
      200_000,
      1,
      1_000_000,
      "Most files one scan may record before it stops and says so.",
      "count",
    ),
  ),
  maxDepth: hiddenFromSettings(
    num(
      "library.max_depth",
      12,
      1,
      64,
      "Deepest directory one scan walks below a library root.",
      "count",
    ),
  ),
  timeBudgetMs: hiddenFromSettings(
    num(
      "library.time_budget_ms",
      15 * 60_000,
      10_000,
      24 * 60 * 60_000,
      "Longest one scan may run before it stops with what it found.",
      "milliseconds",
    ),
  ),
  /**
   * How many files one scan reads at once. Unbounded fan-out opens every file
   * in a collection at the same moment, which on a network share means open
   * handles, memory and CPU that grow with the library instead of with the
   * work in flight. Sixteen keeps a share busy without turning a scan into an
   * outage for everything else on the host.
   *
   * Node runs every asynchronous filesystem call on one thread pool, and the
   * image sizes that pool above this default (see the `UV_THREADPOOL_SIZE`
   * note in the Dockerfile). Raising this past the pool does not read more
   * files at once — it only makes each one wait longer, alongside the pages
   * being served from the same pool.
   */
  readConcurrency: hiddenFromSettings(
    num(
      "library.read_concurrency",
      16,
      1,
      256,
      "Files one scan reads at the same time.",
      "count",
    ),
  ),
  /**
   * How many files one scan identifies before it writes what it found.
   *
   * A scan that identifies the whole root before writing anything has two
   * consequences a person notices: the preview shows nothing until the last
   * file is read, and a scan interrupted at 90 % leaves nothing behind. Both
   * belong to the size of the write, not to the walk, so the batch is the
   * unit: identify a batch, record it, report it, continue.
   *
   * Five hundred keeps a batch small enough to lose without grief and large
   * enough that the write and the progress tick are not the work.
   */
  /**
   * How long a scan defers to a person's request before it carries on.
   *
   * The foreground gate is a courtesy, not a lock: a hold that is never
   * released — a client that walked away mid-request — must not stop the
   * sweep. Above the slowest listing a working share produces; below anything
   * a person would call stuck.
   */
  foregroundResumeMs: hiddenFromSettings(
    num(
      "library.foreground_resume_ms",
      5_000,
      500,
      60_000,
      "Longest a scan waits for a person's request before it continues anyway.",
      "milliseconds",
    ),
  ),
  /**
   * The most titles one metadata refresh request visits.
   *
   * A refresh pages itself, because one batch is not a refresh — the newest
   * twenty-five titles stay the newest twenty-five, and a title with no
   * metadata stays that way until somebody gives it some. This caps the
   * request: past it the caller runs the command again.
   */
  /**
   * The years a release date may name. This is the same window the metadata
   * migration's `CHECK` and the title parser use; one home, so a value cannot
   * be accepted by one layer and refused by the next.
   */
  subjectYear: num(
    null,
    1800,
    1800,
    2_200,
    "The first year a release date may name. The window matches the metadata table's CHECK (1800-2200), so a value this layer accepts is a value the insert accepts.",
    "count",
  ),
  /** Tracks one album folder is read for its tags before the reader gives up. */
  albumTracksRead: num(
    null,
    8,
    1,
    100,
    "Album tracks read looking for the album's own tags.",
    "count",
  ),
  /**
   * File rows read to give one subject a representative path.
   *
   * Metadata needs one path and artwork needs one file, not the whole ledger —
   * a season is hundreds of rows and the detail route pages its own list. Two
   * packages spelled the same twenty, which is how a bound becomes a
   * coincidence.
   */
  metadataFilesPerSubject: num(
    null,
    20,
    1,
    500,
    "File rows read to give one catalog title a representative path.",
    "count",
  ),
  /**
   * Provider hits kept for the review queue when nothing clears the match
   * floor. Enough for a person to recognise the right answer, few enough that
   * the queue stays a shortlist rather than a search result.
   */
  metadataReviewCandidates: num(
    null,
    3,
    1,
    25,
    "Provider hits offered to a person when no match clears the floor.",
    "count",
  ),
  metadataProgressMs: num(
    null,
    250,
    50,
    2_000,
    "How often a streamed metadata refresh may write a progress line. Lookup starts and the last title of every page always write.",
    "milliseconds",
  ),
  scanBatchSize: hiddenFromSettings(
    num(
      "library.scan_batch_size",
      500,
      10,
      5_000,
      "Files one scan identifies and records before it reports progress.",
      "count",
    ),
  ),
  /**
   * Metadata lookups are the expensive rung. A budget bounds an accidental
   * scan of a collection against a provider's rate limit; a scan that reaches
   * it says so and leaves the rest unbalanced rather than hammering.
   */
  lookupBudget: hiddenFromSettings(
    num(
      "library.lookup_budget",
      200,
      0,
      10_000,
      "Most MusicBrainz release lookups one scan may spend on the track-count rung.",
      "count",
    ),
  ),
  lookupCandidates: hiddenFromSettings(
    num(
      "library.lookup_candidates",
      3,
      1,
      10,
      "Search hits one album may inspect on the track-count rung.",
      "count",
    ),
  ),
  /**
   * Online metadata is a fallback, not a guess. A candidate below this score
   * is not accepted on a person's behalf; several candidates above it go to
   * the review queue. The ranker's exact title + year is 1.0 and an exact
   * title with an unknown year is 0.6, so the default admits a confident
   * title match without admitting a containment match.
   */
  metadataMatchFloor: hiddenFromSettings(
    num(
      "library.metadata_match_floor",
      0.6,
      0,
      1,
      "Lowest screen-metadata candidate score accepted automatically; lower scores wait for review.",
      "ratio",
    ),
  ),
  metadataRefreshLimit: hiddenFromSettings(
    num(
      "library.metadata_refresh_limit",
      25,
      1,
      500,
      "Titles one metadata refresh reads per page. A refresh request keeps paging until the catalogue is covered.",
      "count",
    ),
  ),
  backfillLimit: hiddenFromSettings(
    num(
      "library.backfill_limit",
      100,
      1,
      1_000,
      "Policies one bounded backfill run may turn into wanted items; continue with offset for the rest.",
      "count",
    ),
  ),
  writeMetadata: inGroup(
    "metadata",
    bool(
      "library.write_metadata",
      false,
      "Write metadata sidecars (Kodi/TMM NFO, JSON) and artwork into the library. Off by default; writes are backed up, and the Write card in Library → Metadata & artwork previews, applies and undoes them. When this switch is on, a metadata refresh follows through with the writer in the same run. Choose what each media type writes on its own tab.",
    ),
  ),
  metadataWriteLimit: hiddenFromSettings(
    num(
      "library.metadata_write_limit",
      50,
      1,
      500,
      "Titles one NFO and artwork write run may touch; continue with offset for the rest.",
      "count",
    ),
  ),
  castImageLimit: hiddenFromSettings(
    num(
      "library.cast_image_limit",
      20,
      1,
      200,
      "Most actor headshots one title downloads into the library root's .actors folder, in billing order; the rest of the cast keeps name and role only.",
      "count",
    ),
  ),
  enrichBatchLimit: num(
    null,
    25,
    1,
    10_000,
    "Albums one enrichment pass claims when the configured write limit is unset or zero.",
    "count",
  ),
  enrichBatchLimitMax: num(
    null,
    50,
    1,
    10_000,
    "Ceiling on albums one enrichment pass may claim, whatever the configured write limit.",
    "count",
  ),
  enrichMaxAttempts: hiddenFromSettings(
    num(
      "library.enrich_max_attempts",
      8,
      1,
      20,
      "Attempts one album gets when MusicBrainz is busy or unreachable before enrichment settles as failed.",
      "count",
    ),
  ),
  enrichRetryBaseMs: hiddenFromSettings(
    num(
      "library.enrich_retry_base_ms",
      60_000,
      1_000,
      3_600_000,
      "First wait before a failed enrichment attempt is retried; it doubles per attempt.",
      "milliseconds",
    ),
  ),
  enrichRetryMaxMs: hiddenFromSettings(
    num(
      "library.enrich_retry_max_ms",
      3_600_000,
      1_000,
      86_400_000,
      "Longest wait before a failed enrichment attempt is retried.",
      "milliseconds",
    ),
  ),
  trackDurationToleranceMs: hiddenFromSettings(
    num(
      "library.track_duration_tolerance_ms",
      3_000,
      0,
      60_000,
      "How far a track's duration may differ from MusicBrainz before the album is not confirmed.",
      "milliseconds",
    ),
  ),
  /**
   * The fingerprint rung is on by default and reports its prerequisites
   * rather than skipping silently: it needs `fpcalc` and the AcoustID key at
   * `lookups.acoustid_api_key` (or its environment fallback). The switch is
   * edited in Online lookups, and the binary location and cost controls stay
   * deployment overrides rather than generic Music rows.
   */
  fingerprint: scopedTo(
    "music",
    hiddenFromSettings(
      bool(
        "library.fingerprint",
        true,
        "Use Chromaprint fingerprints and AcoustID to identify untagged music. On by default; it reports unavailable unless fpcalc and an AcoustID key are present.",
      ),
    ),
  ),
  fingerprintCommand: scopedTo(
    "music",
    hiddenFromSettings(
      textOf(
        "library.fingerprint_command",
        "fpcalc",
        "The Chromaprint binary the fingerprint rung runs when it is enabled.",
      ),
    ),
  ),
  fingerprintTimeoutMs: scopedTo(
    "music",
    hiddenFromSettings(
      num(
        "library.fingerprint_timeout_ms",
        15_000,
        1_000,
        120_000,
        "Longest one fingerprint command may run.",
        "milliseconds",
      ),
    ),
  ),
  fingerprintMaxPerGroup: scopedTo(
    "music",
    hiddenFromSettings(
      num(
        "library.fingerprint_max_per_group",
        50,
        1,
        500,
        "Most tracks one album folder may fingerprint; a longer set is named, not half-identified.",
        "count",
      ),
    ),
  ),
  acoustidMinScore: scopedTo(
    "music",
    hiddenFromSettings(
      num(
        "library.acoustid_min_score",
        0.8,
        0,
        1,
        "AcoustID match score below which a fingerprint is treated as no answer.",
        "ratio",
      ),
    ),
  ),
  /**
   * Structural, not a preference: AcoustID's published policy is three
   * requests per second, and this is the serial spacing that keeps under it.
   */
  acoustidIntervalMs: num(
    null,
    334,
    100,
    10_000,
    "Serial spacing between AcoustID requests.",
    "milliseconds",
  ),
  fingerprintCacheDays: scopedTo(
    "music",
    hiddenFromSettings(
      num(
        "library.fingerprint_cache_days",
        30,
        0,
        365,
        "Days a fingerprint answer for unchanged bytes is reused; 0 disables the cache.",
        "days",
      ),
    ),
  ),
});
