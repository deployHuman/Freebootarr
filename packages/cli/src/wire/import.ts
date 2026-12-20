/** The import plan: steps, placements, refusals and the recording of what landed. */

/** Import routes. Mirrors `packages/server/src/import.ts` and the core plan. */
export interface ImportStepView {
  kind: string;
  from: string;
  to: string;
  because: string;
}

export interface ImportRefusalView {
  path: string;
  code: string;
  message: string;
}

export interface ImportPlacementView {
  path: string;
  how: string;
  bytes: number;
  /** True when the target was already the placed file, so nothing was written. */
  adopted?: boolean;
}

export interface ImportPlanView {
  steps: ImportStepView[];
  refusals: ImportRefusalView[];
  roots: { downloadRoot: string; libraryRoot: string };
  summary: {
    link: number;
    copy: number;
    move: number;
    sidecar: number;
    /** Present once the server counts the upgrade steps; absent until then. */
    hold?: number;
    finalize?: number;
  };
}

export type ImportRecordingStatus = "recorded" | "skipped" | "unavailable" | "failed";

export interface ImportRecordingView {
  status: ImportRecordingStatus;
  reason?: string;
  entries?: { id: number; path: string; created: boolean }[];
}

export interface ImportResultResponse {
  /** Whether the apply path ran, not whether every file landed. */
  applied: boolean;
  dryRun: boolean;
  /** The import row this apply wrote; absent or null for a dry run. */
  importId?: string | null;
  /** The row's state after the attempt: committed, refused, failed, … */
  importState?: string | null;
  plan: ImportPlanView;
  planToken?: string;
  placed: ImportPlacementView[];
  refused: ImportRefusalView[];
  recording: ImportRecordingView;
  /**
   * Present on a 409: why the apply is a failure. A 200 never carries one.
   */
  failure?: { code: string; reason: string } | null;
}
