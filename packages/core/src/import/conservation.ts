/**
 * Conservation: the placed set must answer the plan before the commit.
 *
 * `place()` verifies each copy and rename as it performs it, but a step that
 * placed nothing at all, or placed a file shorter than the one it planned, is
 * still a step that ran. Without a whole-plan reconciliation such a step
 * becomes a database row that points at a name with nothing complete behind it.
 * The risk list promises this check on every mutation, so it is a pure function
 * over the plan and its outcome: no filesystem, no state, and the same answer
 * for the same pair.
 *
 * What counts is a library name. A hold is a rename into `.held` and a staged
 * replacement writes beside the target, so neither is a touch; the finalize
 * step is the one that must be accounted for. Placements at those intermediate
 * paths are expected work, not stray files, and are not reported as unexpected.
 *
 * Deliberately absent: content hashing (a size is the evidence the plan
 * carries), repair, and any notion of *why* a placement is absent — this module
 * reports the mismatch and leaves the answer to the caller. `validate` and
 * `refuse` steps write nothing and are ignored.
 */

import type {
  FileIdentity,
  ImportPlan,
  ImportRefusalReport,
  PlacementResult,
  PlanStep,
} from "./types.js";

export interface ConservationInput {
  readonly plan: ImportPlan;
  readonly placed: readonly PlacementResult[];
  readonly refused: readonly ImportRefusalReport[];
}

export interface ConservationReport {
  /** True when every planned touch has a file of the planned size, or a recorded refusal. */
  readonly conserved: boolean;
  /** How many planned touches were checked. */
  readonly checked: number;
  /** Planned targets with neither a placement nor a refusal: the dangerous case. */
  readonly missing: readonly string[];
  /** Placed paths the plan never asked for. */
  readonly unexpected: readonly string[];
  /** One entry per finding, code `conservation-mismatch`, message naming the path and the reason. */
  readonly refusals: readonly ImportRefusalReport[];
}

/** The steps that give a library file its name; a hold and a staged copy do not. */
const TOUCHING_KINDS: ReadonlySet<PlanStep["kind"]> = new Set([
  "link",
  "copy",
  "move",
  "sidecar",
  "finalize",
]);

/** Steps that do not write; every other kind names a path the plan performs. */
const INERT_KINDS: ReadonlySet<PlanStep["kind"]> = new Set(["validate", "refuse"]);

interface Touch {
  readonly from: string;
  readonly to: string;
  readonly expectedSource: FileIdentity | undefined;
}

function mismatch(path: string, message: string): ImportRefusalReport {
  return { path, code: "conservation-mismatch", message };
}

/**
 * Every path a touch is made of, walked through the plan's own links.
 *
 * A replacement is three steps — stage to `.partial`, hold the old name,
 * finalize off the staged path — so the refusal that explains a failed stage
 * names the file that was supposed to be staged, not the touch's own source.
 * Without this closure every failed upgrade would look like a missing file.
 */
function chainOf(plan: ImportPlan, touch: Touch): Set<string> {
  const paths = new Set([touch.from, touch.to]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const step of plan.steps) {
      if (!paths.has(step.from) && !paths.has(step.to)) continue;
      for (const candidate of [step.from, step.to]) {
        if (paths.has(candidate)) continue;
        paths.add(candidate);
        grew = true;
      }
    }
  }
  return paths;
}

export function checkConservation(input: ConservationInput): ConservationReport {
  const touches = new Map<string, Touch>();
  const performed = new Set<string>();
  for (const step of input.plan.steps) {
    if (INERT_KINDS.has(step.kind)) continue;
    performed.add(step.to);
    if (!TOUCHING_KINDS.has(step.kind)) continue;
    // A staged replacement is written beside the target, never onto it; its
    // finalize step is the touch.
    if (step.to.endsWith(".partial")) continue;
    if (!touches.has(step.to)) {
      touches.set(step.to, { from: step.from, to: step.to, expectedSource: step.expectedSource });
    }
  }

  const placements = new Map<string, PlacementResult>();
  for (const placement of input.placed) {
    if (!placements.has(placement.path)) placements.set(placement.path, placement);
  }
  const refusedPaths = new Set(input.refused.map((refusal) => refusal.path));

  const missing: string[] = [];
  const findings: ImportRefusalReport[] = [];

  for (const touch of touches.values()) {
    const placement = placements.get(touch.to);
    if (placement === undefined) {
      const chain = chainOf(input.plan, touch);
      if ([...refusedPaths].some((refusedPath) => chain.has(refusedPath))) continue;
      missing.push(touch.to);
      findings.push(
        mismatch(
          touch.to,
          `"${touch.from}" did not land at "${touch.to}": no placement and no refusal was recorded`,
        ),
      );
      continue;
    }
    const expected = touch.expectedSource;
    if (expected !== undefined && placement.bytes !== expected.size) {
      findings.push(
        mismatch(
          touch.to,
          `"${touch.to}" holds ${placement.bytes} bytes; the planned source "${touch.from}" is ${expected.size} bytes`,
        ),
      );
    }
  }

  const unexpected = [...placements.keys()].filter((placedPath) => !performed.has(placedPath));
  for (const placedPath of unexpected) {
    findings.push(
      mismatch(placedPath, `"${placedPath}" was placed but the plan never asked for it`),
    );
  }

  return {
    conserved: missing.length === 0 && unexpected.length === 0 && findings.length === 0,
    checked: touches.size,
    missing,
    unexpected,
    refusals: findings,
  };
}
