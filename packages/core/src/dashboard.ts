/**
 * The Overview page's one read: what happened in a window, what the stack
 * holds now, and the daily series a trend needs.
 *
 * Every number is derived from rows the record already writes, so a page
 * count, a Prometheus gauge and the list behind them cannot disagree. The
 * shapes live here, the SQL lives in `persist/dashboard.ts`, and the re-export
 * below keeps callers on one import path.
 */

import type { DatabaseSync } from "./db.js";
import type { MediaType } from "./domain.js";
import type { JobInfo, JobRun } from "./jobs/types.js";
import type { WantedItem } from "./wanted/types.js";

export const DASHBOARD_WINDOWS = ["today", "7d", "30d"] as const;
export type DashboardWindowKey = (typeof DASHBOARD_WINDOWS)[number];

const DASHBOARD_WINDOW_SET: ReadonlySet<string> = new Set(DASHBOARD_WINDOWS);

export function isDashboardWindow(value: unknown): value is DashboardWindowKey {
  return typeof value === "string" && DASHBOARD_WINDOW_SET.has(value);
}

export interface DashboardWindowView {
  readonly key: DashboardWindowKey;
  readonly days: number;
  readonly since: string;
  readonly until: string;
  readonly timezone: string;
}

export interface DashboardMediaCounts {
  readonly music: number;
  readonly movie: number;
  readonly tv: number;
}

export interface DashboardMediaAmount {
  readonly items: number;
  readonly bytes: number;
}

export interface DashboardMediaSummary {
  readonly evaluated: number;
  readonly approved: number;
  readonly filtered: number;
  /** Wanted items added in the window, i.e. discovered by a run. */
  readonly discovered: number;
  readonly wantedTotal: number;
  readonly wantedByState: Readonly<Record<string, number>>;
  readonly libraryItems: number;
  readonly libraryBytes: number;
}

export interface DashboardReleaseSummary {
  readonly evaluated: number;
  /** Outcomes `approved` and `published` — the ones that moved work forward. */
  readonly approved: number;
  /** Deferred, rejected or below the floor. */
  readonly filtered: number;
}

export interface DashboardGrabSummary {
  readonly total: number;
  readonly byState: Readonly<Record<string, number>>;
}

export interface DashboardImportSummary {
  readonly total: number;
  readonly byState: Readonly<Record<string, number>>;
  readonly committed: number;
  readonly failed: number;
  readonly refused: number;
  readonly files: number;
  /** Bytes placed by committed imports. */
  readonly bytes: number;
}

export interface DashboardLibrarySummary {
  readonly items: number;
  readonly bytes: number;
  readonly byMediaType: Readonly<Record<MediaType, DashboardMediaAmount>>;
  readonly added: DashboardMediaAmount;
}

export interface DashboardLogModule {
  readonly module: string;
  readonly errors: number;
  readonly warnings: number;
}

export interface DashboardLogSummary {
  readonly total: number;
  readonly errors: number;
  readonly warnings: number;
  readonly byLevel: Readonly<Record<string, number>>;
  readonly modules: readonly DashboardLogModule[];
}

export interface DashboardRootView {
  readonly path: string;
  readonly kind: "library" | "download";
  readonly mediaTypes: readonly MediaType[];
  readonly items: number | null;
  readonly bytes: number | null;
  readonly accessible: boolean;
  readonly freeBytes: number | null;
  readonly totalBytes: number | null;
  readonly lastScanAt: string | null;
  readonly lastScanState: string | null;
  readonly lastScanWarnings: number | null;
}

export interface DashboardJobView {
  readonly id: string;
  readonly label: string;
  readonly enabled: boolean;
  readonly running: boolean;
  readonly nextDue: string | null;
  readonly lastStatus: string | null;
  readonly lastFinishedAt: string | null;
  readonly lastError: string | null;
}

export interface DashboardJobsSummary {
  readonly running: boolean;
  readonly enabled: number;
  readonly failed: number;
  readonly jobs: readonly DashboardJobView[];
}

export interface DashboardDayView {
  readonly day: string;
  readonly decisions: DashboardMediaCounts;
  readonly approved: DashboardMediaCounts;
  readonly wantedAdded: DashboardMediaCounts;
  readonly libraryAdded: DashboardMediaCounts;
  readonly grabs: number;
  readonly importsCommitted: number;
  readonly importedBytes: number;
}

export interface DashboardSummary {
  readonly generatedAt: string;
  readonly window: DashboardWindowView;
  readonly releases: DashboardReleaseSummary;
  readonly media: Readonly<Record<MediaType, DashboardMediaSummary>>;
  readonly grabs: DashboardGrabSummary;
  readonly imports: DashboardImportSummary;
  readonly library: DashboardLibrarySummary;
  readonly logs: DashboardLogSummary;
  readonly jobs: DashboardJobsSummary;
  readonly storage: readonly DashboardRootView[];
  /** Daily buckets for the last 30 days, oldest first, in the configured timezone. */
  readonly series: readonly DashboardDayView[];
}

/** What the scheduler hands the read so job outcomes join the same window. */
export interface DashboardJobsInput {
  readonly running: boolean;
  readonly jobs: readonly JobInfo[];
  readonly runs: readonly JobRun[];
}

export interface DashboardOptions {
  readonly window?: DashboardWindowKey;
  readonly now?: Date;
  readonly timeZone?: string;
  readonly wantedItems?: readonly WantedItem[];
  readonly jobs?: DashboardJobsInput;
  readonly database?: DatabaseSync;
}

export { dashboardSummary } from "./persist/dashboard.js";
