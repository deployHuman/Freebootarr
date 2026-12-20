import { createHash } from "node:crypto";
import type {
  ImportFailure,
  ImportPlan,
  ImportRefusalReport,
  ImportState,
  PlacementResult,
} from "@freebootarr/core";

export type ImportRecordingStatus = "recorded" | "skipped" | "unavailable" | "failed";

export class ImportPlanChangedError extends Error {
  constructor() {
    super("The import plan changed. Preview it again before placing files.");
    this.name = "ImportPlanChangedError";
  }
}

export function importPlanToken(plan: ImportPlan, decisionId: number | undefined): string {
  // Include the internal filesystem identity proofs, not just the visible steps.
  return createHash("sha256").update(JSON.stringify({ decisionId, plan })).digest("hex");
}

export interface ImportRecordingView {
  readonly status: ImportRecordingStatus;
  /** Why nothing was recorded, or what the recorder said when it failed. */
  readonly reason?: string;
  readonly entries?: readonly { id: number; path: string; created: boolean }[];
}

export interface ImportRunResult {
  readonly planned: ImportPlan;
  readonly placed: readonly PlacementResult[];
  readonly refused: readonly ImportRefusalReport[];
  readonly dryRun: boolean;
  readonly recording: ImportRecordingView;
  /** The import row id; null for a dry run, which records nothing. */
  readonly importId: string | null;
  /** The row's state after the attempt; null for a dry run. */
  readonly importState: ImportState | null;
  /** Null only for a dry run or a committed apply; a caller must report the rest. */
  readonly failure: ImportFailure | null;
}
