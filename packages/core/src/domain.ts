/**
 * Enumerations and default scoring weights shared by every Freebootarr module.
 *
 * This is the single source of truth for the *vocabulary*, and the migration SQL
 * does **not** generate from it: a migration is immutable history and cannot
 * import a TypeScript module, so each one writes its CHECK list out literally.
 * What keeps the two from drifting is a test — `migrations.test.ts` inserts every
 * constant here into a freshly migrated database, so a value the schema rejects
 * fails the suite rather than the insert at run time.
 */

export const MEDIA_TYPES = ["music", "movie", "tv"] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

/** The phrase error messages use for the accepted media types. */
export const MEDIA_TYPE_EXPECTATION =
  MEDIA_TYPES.length < 2
    ? (MEDIA_TYPES[0] ?? "")
    : `${MEDIA_TYPES.slice(0, -1).join(", ")} or ${MEDIA_TYPES[MEDIA_TYPES.length - 1] ?? ""}`;

/**
 * The download-client category a grab is filed under, one per media type.
 *
 * A category is what makes the client write a download into its own sub-folder,
 * so these names are vocabulary rather than a setting: every decided grab keeps
 * the shared download root ordered by media type. They are the *implication*,
 * not the destination — the library target is still the operator's root, and a
 * provider's "Default category" only applies to grabs whose media type is
 * unknown (a manual search). A client that spells the category differently only
 * by case keeps its own spelling; qBittorrent is matched before it is created.
 */
export const DOWNLOAD_CATEGORIES = {
  music: "music",
  movie: "movies",
  tv: "tv",
} as const satisfies Readonly<Record<MediaType, string>>;

export function downloadCategoryFor(mediaType: MediaType): string {
  return DOWNLOAD_CATEGORIES[mediaType];
}

export const ACTION = Object.freeze({
  search: "search",
  grab: "grab",
  request: "request",
  monitor: "monitor",
  ignore: "ignore",
  import: "import",
} as const);
export type Action = (typeof ACTION)[keyof typeof ACTION];
export const ACTIONS: readonly Action[] = Object.values(ACTION);

/**
 * Outcomes are action-dependent. Discovery records what a producer published;
 * acquisition records what the decision engine approved, deferred or rejected.
 * `approved` is the only outcome that may exist without a gate.
 */
export const OUTCOME = Object.freeze({
  published: "published",
  below_floor: "below_floor",
  approved: "approved",
  deferred: "deferred",
  rejected: "rejected",
} as const);
export type Outcome = (typeof OUTCOME)[keyof typeof OUTCOME];
export const OUTCOMES: readonly Outcome[] = Object.values(OUTCOME);

/** Discovery gates answer "why was this not published?". */
export const DISCOVERY_GATES = [
  "already_owned",
  "release_type",
  "date_precision",
  "name_plausibility",
  "identity",
  "genre_relevance",
  "blocked_subject",
  "no_tags",
  "source_cap",
  "superseded",
] as const;

/** Acquisition gates answer "why was this not grabbed, or why wait?". */
export const ACQUISITION_GATES = [
  "not_wanted",
  "not_available",
  "quality_not_allowed",
  "quality_unknown",
  "release_rejected",
  "protocol_not_allowed",
  "indexer_blocked",
  "indexer_tag_not_allowed",
  "size_below_min",
  "size_above_max",
  "seeders_below_min",
  "language_not_allowed",
  "hardcoded_subs",
  "delay_not_elapsed",
  "blocklisted",
  "already_imported",
  "better_release_queued",
  "upgrade_denied",
  "revision_not_better",
  "format_score_below_min",
  "format_score_improvement_too_small",
  "format_cutoff_met",
  "cutoff_met",
  "no_free_space",
] as const;

export const GATES = [...DISCOVERY_GATES, ...ACQUISITION_GATES] as const;
export type Gate = (typeof GATES)[number];

/** Resolution rungs shared by movie, TV and release-name parsing. */
export const RELEASE_RESOLUTIONS = ["480p", "576p", "720p", "1080p", "2160p"] as const;
export type ReleaseResolution = (typeof RELEASE_RESOLUTIONS)[number];

/** The plan/apply vocabulary shared by file-writing library operations. */
export const OPERATION_ACTION = Object.freeze({
  write: "write",
  skip: "skip",
  refuse: "refuse",
} as const);
export type OperationAction =
  (typeof OPERATION_ACTION)[keyof typeof OPERATION_ACTION];

export const OPERATION_OUTCOME = Object.freeze({
  planned: "planned",
  written: "written",
  skipped: "skipped",
  refused: "refused",
  failed: "failed",
} as const);
export type OperationOutcome =
  (typeof OPERATION_OUTCOME)[keyof typeof OPERATION_OUTCOME];

export const UNDO_OUTCOME = Object.freeze({
  planned: "planned",
  undone: "undone",
  refused: "refused",
  failed: "failed",
} as const);
export type UndoOutcome = (typeof UNDO_OUTCOME)[keyof typeof UNDO_OUTCOME];

/** How bytes are fetched. The download-client and indexer ports share it. */
export const DOWNLOAD_PROTOCOLS = ["torrent", "usenet"] as const;
export type DownloadProtocol = (typeof DOWNLOAD_PROTOCOLS)[number];

export function isDownloadProtocol(value: unknown): value is DownloadProtocol {
  return (
    typeof value === "string" && (DOWNLOAD_PROTOCOLS as readonly string[]).includes(value)
  );
}

export const DEFAULT_WEIGHTS = {
  chart: 1.5,
  relevance: 1.0,
  popularity: 1.0,
  recency: 0.4,
  radio: 0.2,
} as const;
export type Weights = Record<string, number>;

const MEDIA_TYPE_SET: ReadonlySet<string> = new Set(MEDIA_TYPES);
const ACTION_SET: ReadonlySet<string> = new Set(ACTIONS);
const OUTCOME_SET: ReadonlySet<string> = new Set(OUTCOMES);
const GATE_SET: ReadonlySet<string> = new Set(GATES);

export function isMediaType(value: unknown): value is MediaType {
  return typeof value === "string" && MEDIA_TYPE_SET.has(value);
}

export function isAction(value: unknown): value is Action {
  return typeof value === "string" && ACTION_SET.has(value);
}

export function isOutcome(value: unknown): value is Outcome {
  return typeof value === "string" && OUTCOME_SET.has(value);
}

export function isGate(value: unknown): value is Gate {
  return typeof value === "string" && GATE_SET.has(value);
}
