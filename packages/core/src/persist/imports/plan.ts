import type {
  ImportPlan,
  ImportResult,
  PlacementResult,
} from "../../import/types.js";
import { isRecord } from "../../json.js";
import { nonEmptyText } from "../fields.js";

export function positiveInteger(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new TypeError(`${field} must be a positive integer`);
  }
  return value as number;
}

export function isPlacedAs(value: unknown): value is PlacementResult["how"] {
  return value === "link" || value === "copy" || value === "move";
}

/** The schema's rule for a reason code: a stable token, never a sentence. */
function isReasonCodeShape(value: unknown): value is string {
  return typeof value === "string" && /^[a-z][a-z0-9-]*$/.test(value);
}

export function reasonCodeOf(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (!isReasonCodeShape(value)) {
    throw new TypeError(`${field} must be a [a-z][a-z0-9-]* token`);
  }
  return value;
}

export function assertPlan(plan: ImportPlan): ImportPlan {
  if (!isRecord(plan)) throw new TypeError("plan must be an object");
  if (!Array.isArray(plan.steps)) throw new TypeError("plan.steps must be an array");
  if (!isRecord(plan.roots)) throw new TypeError("plan.roots must be an object");
  for (const step of plan.steps) {
    if (!isRecord(step)) throw new TypeError("every plan step must be an object");
    nonEmptyText(step.from, "plan step from");
    nonEmptyText(step.to, "plan step to");
    nonEmptyText(step.kind, "plan step kind");
  }
  return plan;
}

/**
 * Staged path → the path its bytes were read from.
 *
 * A replacement's `finalize` reads the staged copy beside the target; the
 * `link`/`copy`/`move` step that wrote it read the download. Both facts belong
 * to one file, so the record keeps the original source rather than the
 * intermediate name.
 */
export function stagedSourceOf(plan: ImportPlan): Map<string, string> {
  const staged = new Map<string, string>();
  for (const step of plan.steps) {
    if (step.kind !== "finalize") continue;
    const stage = plan.steps.find(
      (other) =>
        other.to === step.from && other.kind !== "finalize" && other.kind !== "hold",
    );
    staged.set(step.from, stage?.from ?? step.from);
  }
  return staged;
}

export interface PlannedFileRow {
  readonly sourcePath: string;
  readonly targetPath: string;
}

/**
 * The file rows a plan implies: one per path the library will hold.
 *
 * An upgrade plans three renames for one file — stage beside the target, hold
 * the copy in place, finalize onto the name. The stage and the hold are
 * moments of one placement, not library files, so neither gets a row: a row
 * whose `target_path` was `.freebootarr-upgrade-….partial` or `.held/…` would
 * be read by every later caller as content that exists in the library. The
 * finalize names the row and the staging step supplies its source; the whole
 * sequence stays in `planned_json` as evidence. One row per final target also
 * keeps `commit`'s "a placed row exists" trigger honest.
 */
export function plannedFileRows(plan: ImportPlan): PlannedFileRow[] {
  const staged = stagedSourceOf(plan);
  const rows: PlannedFileRow[] = [];
  const seen = new Set<string>();
  const add = (row: PlannedFileRow): void => {
    // `(import_id, target_path)` is the primary key; a plan that named one
    // target twice would be the planner's bug, and the first row is evidence.
    if (seen.has(row.targetPath)) return;
    seen.add(row.targetPath);
    rows.push(row);
  };

  for (const step of plan.steps) {
    if (step.kind === "validate" || step.kind === "refuse" || step.kind === "hold") continue;
    if (step.kind === "finalize") {
      add({ sourcePath: staged.get(step.from) ?? step.from, targetPath: step.to });
      continue;
    }
    // The staging half of a replacement: its bytes become the finalize row.
    if (staged.has(step.to)) continue;
    add({ sourcePath: step.from, targetPath: step.to });
  }
  return rows;
}

/**
 * The placements that landed on a library target, in plan order.
 *
 * A replacement reports one placement per step: the staging step placed the
 * bytes beside the target, the hold moved the old copy aside and the finalize
 * renamed the staged file. Only the finalize names a library file, but the
 * mechanism that actually wrote the bytes is the staging step's — a hardlink
 * still shares its inode with the seeding copy after the rename. So the row
 * keeps the final path and the staging mechanism, and a run that only
 * finalized a copy from an earlier attempt keeps the rename it performed.
 */
export function finalPlacements(
  plan: ImportPlan,
  placed: readonly PlacementResult[],
): PlacementResult[] {
  const byPath = new Map(placed.map((placement) => [placement.path, placement]));
  const final: PlacementResult[] = [];
  for (const row of plannedFileRows(plan)) {
    const placement = byPath.get(row.targetPath);
    if (placement === undefined) continue;
    const finalize = plan.steps.find(
      (step) => step.kind === "finalize" && step.to === row.targetPath,
    );
    const staged = finalize === undefined ? undefined : byPath.get(finalize.from);
    final.push(staged === undefined ? placement : { ...placement, how: staged.how });
  }
  return final;
}

export function assertResult(result: ImportResult): ImportResult {
  if (!isRecord(result)) throw new TypeError("result must be an object");
  if (!Array.isArray(result.placed)) throw new TypeError("result.placed must be an array");
  if (!Array.isArray(result.refused)) throw new TypeError("result.refused must be an array");
  if (typeof result.dryRun !== "boolean") throw new TypeError("result.dryRun must be a boolean");
  for (const placement of result.placed) {
    if (!isRecord(placement)) throw new TypeError("every placement must be an object");
    nonEmptyText(placement.path, "placement.path");
    if (!isPlacedAs(placement.how)) {
      throw new TypeError(`placement.how must be link, copy or move (got ${String(placement.how)})`);
    }
    if (!Number.isSafeInteger(placement.bytes) || placement.bytes < 0) {
      throw new TypeError("placement.bytes must be a non-negative safe integer");
    }
  }
  for (const refusal of result.refused) {
    if (!isRecord(refusal)) throw new TypeError("every refusal must be an object");
    nonEmptyText(refusal.path, "refusal.path");
    nonEmptyText(refusal.code, "refusal.code");
  }
  return result;
}
