import type { MediaType } from "./decisions-events";
import type { ScreenTitleFactsView } from "./discover-wanted";
import type { LibraryPageInfo, LibraryRow } from "./library";
import type { MusicEnrichmentSummaryView } from "./music-enrichment";

/** A catalog title's artwork. Local paths are served through the API, never direct. */
export interface ArtworkRef {
  kind: "local" | "embedded" | "provider" | "none";
  path?: string;
  provider?: string;
  id?: string;
  size?: string;
  mime?: string;
  width?: number;
  height?: number;
  source?: "local-nfo" | "embedded" | "tmdb" | "cover-art-archive" | "manual";
}

export type CatalogStatus = "owned" | "partial" | "wanted" | "missing" | "never";

export type CatalogTracking = "never" | "owned" | "future" | "all";

export type CatalogMetadataState =
  | "local"
  | "online"
  | "partial"
  | "stale"
  | "missing"
  | "review";

/** One title in the catalog, derived from placements, wanted items and policy. */
export interface CatalogTitleRow {
  catalogKey: string;
  mediaType: MediaType;
  subjectKind: string;
  subjectId: string;
  name: string;
  sortName: string | null;
  year: number | null;
  overview: string | null;
  status: CatalogStatus;
  tracking: CatalogTracking;
  favourite: boolean;
  priority: number;
  fileCount: number;
  totalBytes: number;
  qualityLabels: string[];
  wantedCount: number;
  poster: ArtworkRef | null;
  backdrop: ArtworkRef | null;
  metadataState: CatalogMetadataState;
  lastAddedAt: string | null;
}

export interface LibraryCatalogResponse {
  titles: CatalogTitleRow[];
  page: LibraryPageInfo;
  counts: {
    titles: number;
    owned: number;
    partial: number;
    wanted: number;
    missing: number;
    never: number;
  };
}

export interface LibraryArtworkRefView {
  kind: string;
  provider: string | null;
  path: string | null;
  size: string | null;
}

export interface LibraryTitleMetadataView extends ScreenTitleFactsView {
  state: CatalogMetadataState;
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
  title: CatalogTitleRow;
  files: LibraryRow[];
  candidates: LibraryMetadataCandidateView[];
  musicEnrichment?: MusicEnrichmentSummaryView | null;
  metadata?: LibraryTitleMetadataView | null;
}

export type MetadataMatchState = "pending" | "accepted" | "rejected" | "never";

/**
 * One review-queue candidate. Named for the route that sends it: the CLI's
 * `MetadataCandidateView` is the *provider search* payload from
 * `/api/metadata/:provider/search`, which is a different shape. Two payloads
 * under one name is what made the wire-parity check compare them.
 */
export interface LibraryMetadataCandidateView {
  id: number;
  catalogKey: string;
  subjectName: string;
  mediaType: MediaType;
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
  state: MetadataMatchState;
  evidence: Record<string, unknown>;
  createdAt: string;
}

export interface LibraryReviewResponse {
  candidates: LibraryMetadataCandidateView[];
  page: LibraryPageInfo;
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
  counts: Record<CatalogMetadataState, number>;
  providers: { id: string; available: boolean; reason: string | null }[];
  missingArtwork: number;
  pendingCandidates: number;
  activeRefresh: MetadataRefreshActivityView | null;
}

export interface LibraryPolicyView {
  catalogKey: string;
  /** The identity the route sends, so a policy row can name its own title. */
  mediaType: string;
  subjectKind: string;
  subjectId: string;
  tracking: CatalogTracking;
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

export type MetadataRefreshSource =
  | "local"
  | "online"
  | "review"
  | "missing"
  | "skipped"
  | "error";

export interface MetadataRefreshItem {
  catalogKey: string;
  mediaType: MediaType;
  name: string;
  source: MetadataRefreshSource;
  state: CatalogMetadataState;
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

export interface MetadataRefreshReport {
  dryRun: boolean;
  scanned: number;
  written: number;
  local: number;
  online: number;
  review: number;
  missing: number;
  skipped: number;
  errors: number;
  items: MetadataRefreshItem[];
  /** False when the sweep stopped early (the caller left). */
  complete: boolean;
  /** Where a follow-up run continues from; null when there is nothing left. */
  nextOffset: number | null;
  /** NFO/artwork writer outcome for the same run when the switch is on. */
  write?: MetadataRefreshWriteSummary | null;
}

export type LibraryBackfillAction = "would-create" | "created" | "exists" | "skipped";

export interface LibraryBackfillItem {
  catalogKey: string;
  mediaType: MediaType;
  subjectKind: string;
  subjectId: string;
  subjectName: string;
  action: LibraryBackfillAction;
  reason: string | null;
  wantedId: string | null;
}

export interface LibraryBackfillReport {
  runId: string | null;
  dryRun: boolean;
  scanned: number;
  matched: number;
  wouldCreate: number;
  created: number;
  skipped: number;
  complete: boolean;
  nextOffset: number | null;
  items: LibraryBackfillItem[];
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
