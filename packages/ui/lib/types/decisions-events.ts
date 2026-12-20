export type MediaType = "music" | "movie" | "tv";

export type Outcome = "published" | "below_floor" | "approved" | "deferred" | "rejected";

export type Severity = "reject" | "defer";

export interface DecisionReason {
  code: string;
  severity: Severity;
  message: string;
  /** Absent when the reason was recorded before attribution existed. */
  source?: string | null;
}

export interface DecisionQuality {
  raterId: string;
  raterVersion: number;
  rank: number;
  label: string;
}

/** The release a decision judged, when the caller supplied it. */
export interface DecisionRelease {
  indexerId: string;
  guid: string | null;
  infoHash: string | null;
  sizeBytes: number | null;
  identityTier: "hash" | "guid" | "none";
  identity: string | null;
}

export interface Decision {
  id: number;
  at: string;
  mediaType: MediaType;
  subjectKind: string;
  subjectId: string;
  subjectName: string;
  action: string;
  outcome: Outcome;
  gate: string | null;
  reasons: DecisionReason[] | null;
  quality: DecisionQuality | null;
  /** Null when the decision was recorded before a release identity was known. */
  release: DecisionRelease | null;
  components: Record<string, number> | null;
  score: number | null;
  reason: string | null;
  runId: string | null;
}

export interface EventRecord {
  id: number;
  at: string;
  type: string;
  actor: string;
  mediaType: MediaType | null;
  subjectKind: string | null;
  subjectId: string | null;
  runId: string | null;
  payload: Record<string, unknown>;
}

export type EventPruneScope = "retention" | "before" | "all";

export interface EventClassCount {
  eventClass: string;
  count: number;
}

export interface EventRetentionStats {
  total: number;
  oldestAt: string | null;
  newestAt: string | null;
  retentionDays: number;
  cutoff: string | null;
  expired: number;
  expiredByClass: EventClassCount[];
  byClass: EventClassCount[];
}

export interface EventPruneResponse {
  dryRun: boolean;
  scope: EventPruneScope;
  retentionDays: number;
  cutoff: string | null;
  eventClass: string | null;
  matched: number;
  deleted: number;
  remaining: number;
  oldestAt: string | null;
  newestAt: string | null;
  byClass: EventClassCount[];
  prunedAt: string;
  markerEventId: number | null;
}

export interface PolicyMember {
  id: string;
  version: number;
  priority: number;
}

export interface PolicyScorer extends PolicyMember {
  component: string;
}

export interface MediaPolicyView {
  mediaType: MediaType;
  activeRater: string | null;
  raters: PolicyMember[];
  scorers: PolicyScorer[];
  validators: PolicyMember[];
}

export type FeatureStatus = "ready" | "partial" | "planned";

export interface Feature {
  id: string;
  area: "monitor" | "acquire" | "configure" | "system";
  label: string;
  status: FeatureStatus;
  summary: string;
  blockedBy?: string;
  route?: string;
  doc?: string;
}

export interface FeaturesResponse {
  counts: FeatureCounts;
  features: Feature[];
  /**
   * The page bounds every list route clamps to. Optional because a deployed
   * client may be talking to a server older than the field; a client that
   * requires it would crash against the previous release.
   */
  limits?: { defaultLimit: number; maxLimit: number };
  /** The reconnect cadence the event stream sends as an SSE `retry:` directive. */
  stream?: { retryMs: number };
}

export interface FeatureCounts {
  ready: number;
  partial: number;
  planned: number;
}

export interface Overview {
  schema: number;
  decisions: {
    total: number;
    byOutcome: Partial<Record<Outcome, number>>;
    byMediaType: Partial<Record<MediaType, number>>;
    byGate: { gate: string; count: number }[];
    byReasonCode: { code: string; count: number }[];
    latestAt: string | null;
    since: string | null;
  };
  events: { total: number; latestId: number | null; latestAt: string | null };
  policies: MediaPolicyView[];
  features: FeatureCounts;
  generatedAt: string;
}

export type DashboardWindowKey = "today" | "7d" | "30d";

export interface DashboardWindowView {
  key: DashboardWindowKey;
  days: number;
  since: string;
  until: string;
  timezone: string;
}

export interface DashboardMediaCounts {
  music: number;
  movie: number;
  tv: number;
}

export interface DashboardMediaAmount {
  items: number;
  bytes: number;
}

export interface DashboardMediaSummary {
  evaluated: number;
  approved: number;
  filtered: number;
  discovered: number;
  wantedTotal: number;
  wantedByState: Record<string, number>;
  libraryItems: number;
  libraryBytes: number;
}

export interface DashboardReleaseSummary {
  evaluated: number;
  approved: number;
  filtered: number;
}

export interface DashboardGrabSummary {
  total: number;
  byState: Record<string, number>;
}

export interface DashboardImportSummary {
  total: number;
  byState: Record<string, number>;
  committed: number;
  failed: number;
  refused: number;
  files: number;
  bytes: number;
}

export interface DashboardLibrarySummary {
  items: number;
  bytes: number;
  byMediaType: Record<MediaType, DashboardMediaAmount>;
  added: DashboardMediaAmount;
}

export interface DashboardLogModule {
  module: string;
  errors: number;
  warnings: number;
}

export interface DashboardLogSummary {
  total: number;
  errors: number;
  warnings: number;
  byLevel: Record<string, number>;
  modules: DashboardLogModule[];
}

export interface DashboardRootView {
  path: string;
  kind: "library" | "download";
  mediaTypes: MediaType[];
  items: number | null;
  bytes: number | null;
  accessible: boolean;
  freeBytes: number | null;
  totalBytes: number | null;
  lastScanAt: string | null;
  lastScanState: string | null;
  lastScanWarnings: number | null;
}

export interface DashboardJobView {
  id: string;
  label: string;
  enabled: boolean;
  running: boolean;
  nextDue: string | null;
  lastStatus: string | null;
  lastFinishedAt: string | null;
  lastError: string | null;
}

export interface DashboardJobsSummary {
  running: boolean;
  enabled: number;
  failed: number;
  jobs: DashboardJobView[];
}

export interface DashboardDayView {
  day: string;
  decisions: DashboardMediaCounts;
  approved: DashboardMediaCounts;
  wantedAdded: DashboardMediaCounts;
  libraryAdded: DashboardMediaCounts;
  grabs: number;
  importsCommitted: number;
  importedBytes: number;
}

export interface DashboardSummary {
  generatedAt: string;
  window: DashboardWindowView;
  releases: DashboardReleaseSummary;
  media: Record<MediaType, DashboardMediaSummary>;
  grabs: DashboardGrabSummary;
  imports: DashboardImportSummary;
  library: DashboardLibrarySummary;
  logs: DashboardLogSummary;
  jobs: DashboardJobsSummary;
  storage: DashboardRootView[];
  series: DashboardDayView[];
}

export interface DecisionResponse {
  decision: Decision;
}
