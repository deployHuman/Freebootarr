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

/** Gate codes are the durable reason vocabulary in decisions and wanted rows. */
export const GATE = {
  alreadyOwned: "already_owned",
  releaseType: "release_type",
  datePrecision: "date_precision",
  namePlausibility: "name_plausibility",
  identity: "identity",
  genreRelevance: "genre_relevance",
  blockedSubject: "blocked_subject",
  noTags: "no_tags",
  sourceCap: "source_cap",
  superseded: "superseded",
  notWanted: "not_wanted",
  notAvailable: "not_available",
  qualityNotAllowed: "quality_not_allowed",
  qualityUnknown: "quality_unknown",
  releaseRejected: "release_rejected",
  protocolNotAllowed: "protocol_not_allowed",
  indexerBlocked: "indexer_blocked",
  indexerTagNotAllowed: "indexer_tag_not_allowed",
  sizeBelowMin: "size_below_min",
  sizeAboveMax: "size_above_max",
  seedersBelowMin: "seeders_below_min",
  languageNotAllowed: "language_not_allowed",
  hardcodedSubs: "hardcoded_subs",
  delayNotElapsed: "delay_not_elapsed",
  blocklisted: "blocklisted",
  alreadyImported: "already_imported",
  betterReleaseQueued: "better_release_queued",
  upgradeDenied: "upgrade_denied",
  revisionNotBetter: "revision_not_better",
  formatScoreBelowMin: "format_score_below_min",
  formatScoreImprovementTooSmall: "format_score_improvement_too_small",
  formatCutoffMet: "format_cutoff_met",
  cutoffMet: "cutoff_met",
  noFreeSpace: "no_free_space",
} as const;
export type Gate = (typeof GATE)[keyof typeof GATE];

/** Discovery gates answer "why was this not published?". */
export const DISCOVERY_GATES = [
  GATE.alreadyOwned,
  GATE.releaseType,
  GATE.datePrecision,
  GATE.namePlausibility,
  GATE.identity,
  GATE.genreRelevance,
  GATE.blockedSubject,
  GATE.noTags,
  GATE.sourceCap,
  GATE.superseded,
] as const;

/** Acquisition gates answer "why was this not grabbed, or why wait?". */
export const ACQUISITION_GATES = [
  GATE.notWanted,
  GATE.notAvailable,
  GATE.qualityNotAllowed,
  GATE.qualityUnknown,
  GATE.releaseRejected,
  GATE.protocolNotAllowed,
  GATE.indexerBlocked,
  GATE.indexerTagNotAllowed,
  GATE.sizeBelowMin,
  GATE.sizeAboveMax,
  GATE.seedersBelowMin,
  GATE.languageNotAllowed,
  GATE.hardcodedSubs,
  GATE.delayNotElapsed,
  GATE.blocklisted,
  GATE.alreadyImported,
  GATE.betterReleaseQueued,
  GATE.upgradeDenied,
  GATE.revisionNotBetter,
  GATE.formatScoreBelowMin,
  GATE.formatScoreImprovementTooSmall,
  GATE.formatCutoffMet,
  GATE.cutoffMet,
  GATE.noFreeSpace,
] as const;

export const GATES = [...DISCOVERY_GATES, ...ACQUISITION_GATES] as const;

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

export const DOWNLOAD_PROTOCOL = {
  torrent: "torrent",
  usenet: "usenet",
} as const satisfies Readonly<Record<DownloadProtocol, DownloadProtocol>>;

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
