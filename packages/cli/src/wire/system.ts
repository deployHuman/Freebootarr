/** The server about itself: overview, diagnostics, the schema it runs and the logs it keeps. */

import type { FeatureCounts, MediaType } from "./common.js";
import type { MediaPolicyView } from "./decisions.js";

export interface DecisionStats {
  total: number;
  byOutcome: Record<string, number>;
  byMediaType: Record<string, number>;
  byGate: { gate: string; count: number }[];
  byReasonCode: { code: string; count: number }[];
  latestAt: string | null;
  since: string | null;
}

export interface EventStats {
  total: number;
  latestId: number | null;
  latestAt: string | null;
}

export interface OverviewResponse {
  schema: number;
  decisions: DecisionStats;
  events: EventStats;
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

export interface SystemInfo {
  schema: number;
  latestSchema: number;
  /** `applied` is absent on a build that predates it. */
  migrations: { version: number; name: string; applied?: boolean }[];
  dbPath: string;
  stateDir: string;
  pending: boolean;
  /** Absent on a build that predates the field, or when the query failed. */
  sqliteVersion?: string | null;
}

/** What the process is running inside; absent on an older server. */
export interface RuntimeEnvironmentView {
  container: boolean;
  dockerDesktop: boolean;
  evidence: string[];
}

export interface DiagnosticsResponse {
  system: SystemInfo;
  decisions: DecisionStats;
  events: EventStats;
  runtime?: RuntimeEnvironmentView;
}

export interface LogRecord {
  id?: number;
  at: string;
  level: string;
  module: string;
  message: string;
  source: { file: string | null; line: number | null; method: string | null };
  context?: Record<string, unknown> | null;
  error?: { name: string; message: string; stack: string | null; code: string | null } | null;
  runId?: string | null;
  mediaType?: string | null;
  subjectKind?: string | null;
  subjectId?: string | null;
}

export interface LogsResponse {
  logs: LogRecord[];
}

export interface LogCounts {
  byLevel: Record<string, number>;
  byModule: Record<string, number>;
  total: number;
}
