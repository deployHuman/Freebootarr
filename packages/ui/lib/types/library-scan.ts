import type { DecisionQuality } from "./decisions-events";
import type { LibraryRow } from "./library";

/** Scanning an existing library. Mirrors `packages/cli/src/wire/library.ts`. */

export type ScanState = "running" | "done" | "failed" | "cancelled";

export type ScanConfidence = "confirmed" | "possible" | "unmatched";

export type ScanAction = "adopt" | "none";

export interface LibraryScanRootView {
  path: string;
  mediaType: string;
  realPath: string | null;
  error: string | null;
}

export interface LibraryScanCountsView {
  total: number;
  byConfidence: Record<string, number>;
  byAction: Record<string, number>;
  byMediaType: Record<string, number>;
}

export interface LibraryScanView {
  id: string;
  state: ScanState;
  startedAt: string;
  finishedAt: string | null;
  roots: LibraryScanRootView[];
  mediaTypes: string[];
  fingerprint: boolean;
  warnings: string[];
  counts: LibraryScanCountsView;
  reason: string | null;
}

export interface ScanFileIdentityView {
  dev: number;
  ino: number;
  mtimeMs: number;
  sizeBytes: number;
}

export interface ScanSubjectView {
  kind: string;
  id: string;
  name: string;
}

export interface ScanAudioFactsView {
  lossless: boolean;
  bitrateKbps: number | null;
  bitDepth: number | null;
  sampleRate: number | null;
  durationMs: number | null;
  trackNumber: number | null;
  discNumber: number | null;
  discCount: number | null;
  trackCount: number | null;
}

export interface ScanTemplateValuesView {
  albumartist?: string;
  release?: string;
  disc?: number;
  track?: number;
  title?: string;
  year?: number;
  quality?: string;
  ext?: string;
  compilation?: boolean;
  multiDisc?: boolean;
}

export interface ScanFactsView {
  tags: Record<string, string>;
  audio: ScanAudioFactsView | null;
  quality: DecisionQuality | null;
  components: Record<string, number> | null;
  revision: { version: number; proper: boolean } | null;
  template: ScanTemplateValuesView;
}

export interface LibraryScanItemView {
  id: number;
  scanId: string;
  path: string;
  mediaType: string;
  sizeBytes: number;
  identity: ScanFileIdentityView;
  rung: number | null;
  confidence: ScanConfidence;
  subject: ScanSubjectView | null;
  action: ScanAction;
  reason: string;
  facts: ScanFactsView;
}

export interface LibraryScanListResponse {
  scans: LibraryScanView[];
  page: { limit: number; offset: number; returned: number; total: number };
}

export interface LibraryScanDetailResponse {
  scan: LibraryScanView;
  items: LibraryScanItemView[];
  page: { limit: number; offset: number; returned: number };
}

export interface LibraryScanStartResponse {
  scan: LibraryScanView;
}

/** The result of importing every matched row from an existing preview. */
export interface LibraryScanImportResponse {
  scanId: string;
  imported: number;
  alreadyOwned: number;
  refused: number;
  catalogKeys: number;
  refreshed: {
    scanned: number;
    written: number;
    local: number;
    online: number;
    review: number;
    missing: number;
    skipped: number;
    errors: number;
  };
}

/** The adoption result. Mirrors `packages/cli/src/wire/library.ts`. */

export type AdoptItemAction =
  | "adopted"
  | "would-adopt"
  | "already-adopted"
  | "already-owned"
  | "refused";

export type AdoptRefusal =
  | "scan-not-found"
  | "item-not-in-scan"
  | "not-adoptable"
  | "no-subject"
  | "changed-since-scan"
  | "outside-root";

export interface AdoptItemOutcomeView {
  itemId: number;
  path: string;
  mediaType: string;
  action: AdoptItemAction;
  entry: LibraryRow | null;
  proposed: {
    subjectKind: string;
    subjectId: string;
    subjectName: string;
    quality: DecisionQuality | null;
  } | null;
  code: AdoptRefusal | null;
  message: string | null;
}

export interface LibraryAdoptResponse {
  scanId: string;
  dryRun: boolean;
  items: AdoptItemOutcomeView[];
  counts: {
    adopted: number;
    wouldAdopt: number;
    alreadyOwned: number;
    refused: number;
  };
}

/** Organise and undo. Mirrors `packages/cli/src/wire/library.ts`. */

export type OrganiseStepKind = "hold" | "move" | "skip";

export type OrganiseStepOutcome = "planned" | "moved" | "held" | "skipped" | "failed";

export interface OrganiseStepView {
  itemId: number;
  kind: OrganiseStepKind;
  from: string;
  to: string;
  template: string;
  reason: string;
  outcome: OrganiseStepOutcome;
  mechanism: "link" | "copy" | null;
}

export interface OrganiseRefusalView {
  itemId: number | null;
  path: string;
  code: string;
  message: string;
}

export interface OrganiseBulkView {
  targets: number;
  targetLimit: number;
  largestShare: number;
  shareLimit: number;
  largestShareDirectory: string | null;
  overLimit: boolean;
  overShare: boolean;
  refused: boolean;
  overridden: boolean;
}

export interface OrganisePlanResponse {
  scanId: string;
  dryRun: boolean;
  steps: OrganiseStepView[];
  refusals: OrganiseRefusalView[];
  bulk: OrganiseBulkView | null;
  runId: string | null;
  counts: { moves: number; holds: number; skipped: number; refused: number };
  templates: string[];
}

export interface UndoStepView {
  moveId: number;
  from: string;
  to: string;
  reason: string;
  outcome: "planned" | "undone" | "failed";
}

export interface UndoPlanResponse {
  runId: string;
  dryRun: boolean;
  steps: UndoStepView[];
  refusals: OrganiseRefusalView[];
  counts: { undone: number; refused: number };
}

/** Tag repair. Mirrors `packages/cli/src/wire/library.ts`. */

export type TagRepairActionView = "write" | "skip" | "refuse";

export type TagRepairOutcomeView = "planned" | "written" | "skipped" | "refused" | "failed";

export interface TagChangeView {
  field: string;
  before: string | null;
  after: string;
}

export interface TagRepairItemView {
  itemId: number;
  path: string;
  format: string | null;
  action: TagRepairActionView;
  outcome: TagRepairOutcomeView;
  changes: TagChangeView[];
  backupPath: string | null;
  code: string | null;
  message: string | null;
}

export interface TagRepairResponse {
  runId: string;
  scanId: string;
  dryRun: boolean;
  writeTags: boolean;
  items: TagRepairItemView[];
  counts: {
    planned: number;
    written: number;
    skipped: number;
    refused: number;
    failed: number;
  };
}
