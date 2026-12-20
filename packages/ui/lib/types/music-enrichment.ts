/** Music enrichment queue and revert. Mirrors the music routes in `library-catalog.ts`. */

export type MusicEnrichmentStatusView =
  | "pending"
  | "running"
  | "review"
  | "done"
  | "failed"
  | "skipped";

export interface MusicEnrichmentCountsView {
  pending: number;
  running: number;
  review: number;
  done: number;
  failed: number;
  skipped: number;
}

export interface MusicEnrichmentSummaryView {
  status: MusicEnrichmentStatusView;
  releaseMbid: string | null;
  lastError: string | null;
  attempts: number;
  updatedAt: string;
  runId: string | null;
}

export interface MusicEnrichQueueRowView {
  catalogKey: string;
  subjectId: string;
  root: string;
  status: MusicEnrichmentStatusView;
  attempts: number;
  nextAttemptAt: string | null;
  releaseMbid: string | null;
  lastError: string | null;
  enqueuedAt: string;
  updatedAt: string;
  processedAt: string | null;
  runId: string | null;
  detail: Record<string, unknown> | null;
}

export interface MusicEnrichQueueResponse {
  rows: MusicEnrichQueueRowView[];
  counts: MusicEnrichmentCountsView;
  albums: number;
  untracked: number;
  writeTags: boolean;
  writeMetadata: boolean;
}

export interface MusicEnrichBackfillResponse {
  dryRun: boolean;
  runId: string | null;
  scanned: number;
  matched: number;
  eligible: number;
  wouldQueue: number;
  queued: number;
  keys: string[];
  complete: boolean;
  nextOffset: number | null;
}

export interface MusicEnrichRevertStepView {
  kind: string;
  catalogKey: string;
  path: string;
  backupPath: string | null;
  outcome: "planned" | "reverted" | "refused" | "failed";
  reason: string | null;
}

export interface MusicEnrichRevertCounts {
  planned: number;
  reverted: number;
  refused: number;
  failed: number;
}

export interface MusicEnrichRevertReport {
  catalogKey: string;
  runId: string;
  dryRun: boolean;
  steps: MusicEnrichRevertStepView[];
  counts: MusicEnrichRevertCounts;
}
