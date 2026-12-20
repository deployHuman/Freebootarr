/**
 * Placement: the only module that writes.
 *
 * The chain is move → hardlink → copy and `placed[].how` records the
 * mechanism that actually held, so a fallback is visible instead of implied.
 * A link is the normal success: instant, free, and one inode behind the
 * library name and the seeding name. A copy is the fallback, and it never
 * writes at the final name — bytes go to a dot-prefixed, non-media temporary
 * in the destination directory, are flushed and closed, and only then does the
 * final name appear through an operation that cannot replace. A process crash
 * therefore leaves a dot file the next sweep can find, never a short file that
 * looks imported.
 *
 * A target that appeared after planning is adopted only when it is provably
 * the same content — the same inode, or the same size with every byte equal. A
 * name is not evidence, and a size alone is not either. `placed[].adopted`
 * records that case, so a re-import of an unchanged file says "already
 * present" instead of claiming a placement it did not perform.
 *
 * The refusal union has no generic I/O code: an unexpected filesystem error is
 * reported as `protected` (the destination refused the write) with the OS
 * error in the message, because a caller must still see a recorded reason
 * rather than a silent skip.
 */

import { loggerFor } from "../logs/root.js";
import type { ImportPlan, ImportRefusalReport, PlacementResult } from "./types.js";
import {
  applyReplacement,
  finalizeStep,
  holdStep,
  replacementAt,
  replacementRefusal,
  withReplacementLock,
} from "./place/replacement.js";
import { placeStep } from "./place/step.js";
import type { PlaceOperations, PlaceOutcome, StepOutcome } from "./place/types.js";

export type { PlaceOperations, PlaceOutcome } from "./place/types.js";

/**
 * Perform a plan. Every step is independent: one refusal is recorded and the
 * next file is attempted, so a side file can never abort the media file it
 * belongs to, and a caller sees every failure with its reason.
 */
export async function placeImport(
  plan: ImportPlan,
  operations: PlaceOperations = {},
): Promise<PlaceOutcome> {
  const log = operations.logger ?? loggerFor("import.place");
  const placed: PlacementResult[] = [];
  const refused: ImportRefusalReport[] = [];

  for (let index = 0; index < plan.steps.length; index += 1) {
    const step = plan.steps[index];
    if (step === undefined) continue;
    if (step.kind === "validate") continue;
    // A `refuse` step is a recorded decision, not an action.
    if (step.kind === "refuse") continue;
    const replacement = replacementAt(plan.steps, index);
    let outcomes: readonly StepOutcome[];
    if (replacement !== null) {
      outcomes = await withReplacementLock(replacement.finalize.to, () =>
        applyReplacement(replacement, operations, plan.roots));
      index += replacement.stage === null ? 1 : 2;
    } else if (step.kind === "hold") {
      // Existing low-level callers can exercise an isolated rename. A
      // planner-produced hold is not independent of its finalization.
      outcomes = [step.expectedSource === undefined
        ? await holdStep(step, plan.roots)
        : replacementRefusal(step.from, "the replacement plan has no finalization step")];
    } else if (step.kind === "finalize") {
      // A crash after a hold can be replanned as just a verified finalization.
      outcomes = [await withReplacementLock(step.to, () => finalizeStep(step, plan.roots))];
    } else {
      outcomes = [await placeStep(step, operations, plan.roots)];
    }
    for (const outcome of outcomes) {
      if ("placement" in outcome) {
        placed.push(outcome.placement);
        log.debug("file placed", {
          path: outcome.placement.path,
          how: outcome.placement.how,
          bytes: outcome.placement.bytes,
          adopted: outcome.placement.adopted === true,
        });
      } else {
        refused.push(outcome.refusal);
        // The path already travels in the result; the line only needs the code.
        log.warn("file refused", { code: outcome.refusal.code });
      }
    }
  }

  return { placed, refused };
}
