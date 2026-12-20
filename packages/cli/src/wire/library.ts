/** Placed library entries and the held files retention keeps. */

import type { DecisionQuality } from "./decisions.js";
import type { ScreenTitleFactsView } from "./discover.js";

export interface HeldCopy {
  path: string;
  target: string;
  mtimeMs: number;
  sizeBytes: number;
}

export type HeldSweepReason = "retained" | "only-copy" | "expired" | "disabled" | "refused";

export interface HeldSweepEntry extends HeldCopy {
  reason: HeldSweepReason;
  detail?: string;
}

export interface HeldReportResponse {
  libraryRoot: string;
  retentionDays: number;
  disabled: boolean;
  holds: HeldCopy[];
  count: number;
  bytes: number;
}

export interface HeldSweepResponse {
  libraryRoot: string;
  retentionDays: number;
  dryRun: boolean;
  removed: HeldSweepEntry[];
  kept: HeldSweepEntry[];
  refused: HeldSweepEntry[];
  warnings: string[];
}

/** Library read routes. Mirrors `packages/server/src/library.ts`. */
export interface LibraryEntryView {
  id: number;
  recordedAt: string;
  decidedAt: string | null;
  decisionId: number | null;
  origin: "import" | "adopted" | "organised";
  mediaType: string;
  subjectKind: string;
  subjectId: string;
  subjectName: string;
  path: string;
  sizeBytes: number;
  placedHow: string;
  quality: DecisionQuality | null;
  components: Record<string, number> | null;
  revision: { version: number; proper: boolean } | null;
  updatedAt: string | null;
}

export interface LibraryEntriesResponse {
  entries: LibraryEntryView[];
  page: { limit: number; offset: number; returned: number };
}

export interface LibraryEntryResponse {
  entry: LibraryEntryView;
}

export interface LibraryStatsResponse {
  /** Counts per media type, keyed by type — a map, not a list of rows. */
  stats: {
    total: number;
    byMediaType: Record<string, number>;
    byQuality: { quality: string; entries: number }[];
  };
}

/** The title catalog and its verbs. Mirrors `packages/server/src/library-catalog.ts`. */

export interface ArtworkRefView {
  kind: "local" | "provider" | "none";
  path?: string;
  provider?: string;
  id?: string;
  size?: string;
  width?: number;
  height?: number;
  source?: "local-nfo" | "embedded" | "tmdb" | "cover-art-archive" | "manual";
}

export type CatalogStatusView = "owned" | "partial" | "wanted" | "missing" | "never";
export type CatalogTrackingView = "never" | "owned" | "future" | "all";
export type CatalogMetadataStateView =
  | "local"
  | "online"
  | "partial"
  | "stale"
  | "missing"
  | "review";

export interface CatalogTitleView {
  catalogKey: string;
  mediaType: string;
  subjectKind: string;
  subjectId: string;
  name: string;
  sortName: string | null;
  year: number | null;
  overview: string | null;
  status: CatalogStatusView;
  tracking: CatalogTrackingView;
  favourite: boolean;
  priority: number;
  fileCount: number;
  totalBytes: number;
  qualityLabels: string[];
  wantedCount: number;
  poster: ArtworkRefView | null;
  backdrop: ArtworkRefView | null;
  metadataState: CatalogMetadataStateView;
  lastAddedAt: string | null;
}

export interface LibraryCatalogResponse {
  titles: CatalogTitleView[];
  page: { limit: number; offset: number; returned: number };
  counts: {
    titles: number;
    owned: number;
    partial: number;
    wanted: number;
    missing: number;
    never: number;
  };
}

export type MetadataCandidateStateView = "pending" | "accepted" | "rejected" | "never";

export interface LibraryMetadataCandidateView {
  id: number;
  catalogKey: string;
  mediaType: string;
  subjectName: string;
  provider: string;
  providerId: string;
  kind: string;
  name: string;
  originalTitle: string | null;
  overview: string | null;
  posterPath: string | null;
  year: number | null;
  score: number | null;
  source: "local" | "online" | "manual";
  evidence: Record<string, unknown>;
  state: MetadataCandidateStateView;
  createdAt: string;
}

export interface LibraryArtworkRefView {
  kind: string;
  provider: string | null;
  path: string | null;
  size: string | null;
}

export interface LibraryTitleMetadataView extends ScreenTitleFactsView {
  state: CatalogMetadataStateView;
  fetchedAt: string | null;
  updatedAt: string;
  provider: string | null;
  providerId: string | null;
  localNfoPath: string | null;
  originalTitle: string | null;
  runtimeMinutes: number | null;
  rating: { value: number; votes: number } | null;
  genres: string[];
  artworkRefs: LibraryArtworkRefView[];
}

export interface LibraryCatalogDetailResponse {
  title: CatalogTitleView;
  files: LibraryEntryView[];
  candidates: LibraryMetadataCandidateView[];
  musicEnrichment?: MusicEnrichmentSummaryView | null;
  metadata?: LibraryTitleMetadataView | null;
}

export interface LibraryReviewResponse {
  candidates: LibraryMetadataCandidateView[];
  page: { limit: number; offset: number; returned: number };
}

export interface LibraryReviewSearchResponse {
  candidate: LibraryMetadataCandidateView;
  dryRun: boolean;
  query: string;
  year: number | null;
  found: number;
  written: number;
  warnings: string[];
}

export interface MetadataRefreshActivityView {
  id: string;
  source: "request" | "job";
  startedAt: string;
  phase: "refresh" | "write";
  done: number;
  total: number;
  current: { catalogKey: string; mediaType: string; name: string } | null;
  outcome: { source: string | null; state: string | null } | null;
  counts: {
    local: number;
    online: number;
    review: number;
    missing: number;
    skipped: number;
    errors: number;
  };
  write: {
    scanned: number;
    written: number;
    skipped: number;
    refused: number;
    failed: number;
  } | null;
}

export interface LibraryMetadataSummaryResponse {
  counts: Record<CatalogMetadataStateView, number>;
  providers: { id: string; available: boolean; reason: string | null }[];
  missingArtwork: number;
  pendingCandidates: number;
  activeRefresh: MetadataRefreshActivityView | null;
}

export interface LibraryPolicyView {
  catalogKey: string;
  mediaType: string;
  subjectKind: string;
  subjectId: string;
  tracking: CatalogTrackingView;
  favourite: boolean;
  priority: number;
  origin: "manual" | "import-list" | "delete" | "migration";
  reason: string | null;
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
}

export interface LibraryPolicyResponse {
  policy: LibraryPolicyView;
  before: LibraryPolicyView | null;
  dryRun?: boolean;
}

export type MetadataRefreshSourceView =
  | "local"
  | "online"
  | "review"
  | "missing"
  | "skipped"
  | "error";

export interface MetadataRefreshItemView {
  catalogKey: string;
  mediaType: string;
  name: string;
  source: MetadataRefreshSourceView;
  state: CatalogMetadataStateView;
  warnings: string[];
}

export interface MetadataRefreshWriteSummary {
  enabled: boolean;
  scanned: number;
  written: number;
  skipped: number;
  refused: number;
  failed: number;
  pages: number;
  complete: boolean;
  nextOffset: number | null;
}

export interface MetadataRefreshReportView {
  dryRun: boolean;
  scanned: number;
  written: number;
  local: number;
  online: number;
  review: number;
  missing: number;
  skipped: number;
  errors: number;
  items: MetadataRefreshItemView[];
  /** False when the sweep stopped early (the caller left). */
  complete: boolean;
  /** Where a follow-up run continues from; null when there is nothing left. */
  nextOffset: number | null;
  /** NFO/artwork writer outcome for the same run when the switch is on. */
  write?: MetadataRefreshWriteSummary | null;
}

export type LibraryBackfillActionView = "would-create" | "created" | "exists" | "skipped";

export interface LibraryBackfillItemView {
  catalogKey: string;
  mediaType: string;
  subjectKind: string;
  subjectId: string;
  subjectName: string;
  action: LibraryBackfillActionView;
  reason: string | null;
  wantedId: string | null;
}

export interface LibraryBackfillReportView {
  /** The recorded run id; null for a dry run, which records nothing. */
  runId: string | null;
  dryRun: boolean;
  scanned: number;
  matched: number;
  wouldCreate: number;
  created: number;
  skipped: number;
  complete: boolean;
  nextOffset: number | null;
  items: LibraryBackfillItemView[];
}

/** One episode from `GET /api/library/episodes`. */
export interface LibraryEpisodeView {
  subjectId: string;
  seriesKey: string;
  seriesName: string;
  seasonNumber: number | null;
  episodeNumber: number | null;
  absolute: number | null;
  absoluteRange: [number, number] | null;
  special: boolean;
  seasonPack: boolean;
  entryIds: number[];
  path: string;
  sizeBytes: number;
  qualityLabels: string[];
  recordedAt: string;
  monitored: boolean;
}

export interface LibraryEpisodesResponse {
  items: LibraryEpisodeView[];
  page: { limit: number; offset: number; returned: number; total: number };
}

/** NFO and artwork writing into the library. Mirrors `packages/core/src/library/metadata-write.ts`. */

export type MetadataWriteKindView =
  | "nfo"
  | "json"
  | "poster"
  | "backdrop"
  | "cover"
  | "logo"
  | "banner"
  | "landscape"
  | "clearart"
  | "discart"
  | "season-poster"
  | "actor";

export interface MetadataWriteItemView {
  catalogKey: string;
  mediaType: string;
  name: string;
  kind: MetadataWriteKindView;
  targetPath: string;
  action: "write" | "skip" | "refuse";
  outcome: "planned" | "written" | "skipped" | "refused" | "failed";
  code: string | null;
  message: string | null;
  bytes: number | null;
  backupPath: string | null;
  replacesExisting: boolean;
}

export interface MetadataWriteReportView {
  runId: string | null;
  dryRun: boolean;
  writeMetadata: boolean;
  includeArtwork: boolean;
  scanned: number;
  matched: number;
  planned: number;
  written: number;
  skipped: number;
  refused: number;
  failed: number;
  complete: boolean;
  nextOffset: number | null;
  items: MetadataWriteItemView[];
}

export interface MetadataWriteUndoStepView {
  writeId: number;
  catalogKey: string;
  kind: MetadataWriteKindView;
  targetPath: string;
  backupPath: string | null;
  outcome: "planned" | "undone" | "refused" | "failed";
  reason: string | null;
}

export interface MetadataWriteUndoResponse {
  runId: string;
  dryRun: boolean;
  steps: MetadataWriteUndoStepView[];
  counts: { undone: number; refused: number; failed: number };
}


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
