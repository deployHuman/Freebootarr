import type { BulkReport } from "../../import/bulk.js";
import type { Settings } from "../../settings/specs.js";

export const ORGANISE_REFUSALS = [
  "scan-not-found",
  "scan-running",
  "item-not-in-scan",
  "not-confirmed",
  "no-subject",
  "changed-since-scan",
  "outside-root",
  "template-invalid",
  "target-is-directory",
  "duplicate-target",
  "bulk-guard",
  "hold-failed",
  "move-failed",
  "library-read-only",
  "target-exists",
  "missing",
  "changed-since-move",
] as const;
export type OrganiseRefusalCode = (typeof ORGANISE_REFUSALS)[number];

export interface OrganiseRefusal {
  readonly itemId: number | null;
  readonly path: string;
  readonly code: OrganiseRefusalCode;
  readonly message: string;
}

export type OrganiseStepKind = "hold" | "move" | "skip";
export type OrganiseStepOutcome = "planned" | "moved" | "held" | "skipped" | "failed";
export const ORGANISE_STEP_OUTCOME = {
  planned: "planned",
  moved: "moved",
  held: "held",
  skipped: "skipped",
  failed: "failed",
} as const satisfies Readonly<Record<OrganiseStepOutcome, OrganiseStepOutcome>>;

export interface OrganiseStep {
  readonly itemId: number;
  readonly kind: OrganiseStepKind;
  readonly from: string;
  readonly to: string;
  readonly template: string;
  reason: string;
  outcome: OrganiseStepOutcome;
  mechanism: "link" | "copy" | null;
}

export interface OrganiseCounts {
  readonly moves: number;
  readonly holds: number;
  readonly skipped: number;
  readonly refused: number;
}

export interface OrganisePlan {
  readonly scanId: string;
  readonly dryRun: boolean;
  readonly steps: readonly OrganiseStep[];
  readonly refusals: readonly OrganiseRefusal[];
  readonly bulk: BulkReport | null;
  /** Null on a dry run; the id an undo names after an apply. */
  readonly runId: string | null;
  readonly counts: OrganiseCounts;
  /**
   * The templates that were effective for this plan, one per distinct value.
   * A per-run override appears here, so the preview shows what will run.
   */
  readonly templates: readonly string[];
}

export interface OrganiseRequest {
  readonly scanId: string;
  readonly items: readonly number[];
  /** Defaults to true; a dry run writes nothing. */
  readonly dryRun?: boolean;
  /** The operator's explicit permission for a plan over the bulk bounds. */
  readonly allowBulk?: boolean;
  /** One run's template; absent uses the per-media setting. */
  readonly template?: string;
  readonly recordedAt?: string;
}

export interface UndoStep {
  readonly moveId: number;
  readonly from: string;
  readonly to: string;
  readonly reason: string;
  outcome: "planned" | "undone" | "failed";
}

export interface UndoPlan {
  readonly runId: string;
  readonly dryRun: boolean;
  readonly steps: readonly UndoStep[];
  readonly refusals: readonly OrganiseRefusal[];
  readonly counts: { readonly undone: number; readonly refused: number };
}

export interface OrganiseOptions {
  readonly settings?: Settings | undefined;
  readonly recordedAt?: string;
  readonly logger?: ((message: string, context?: Record<string, unknown>) => void) | undefined;
}

export class OrganiseRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OrganiseRequestError";
  }
}

export class MoveError extends Error {
  readonly code: OrganiseRefusalCode;

  constructor(code: OrganiseRefusalCode, message: string) {
    super(message);
    this.name = "MoveError";
    this.code = code;
  }
}
