/**
 * Public surface of library organisation.
 *
 * The units live in this folder by responsibility: shared types and errors,
 * filesystem move/copy/hold primitives, planning, crash reconciliation, apply,
 * the run loop and undo. Callers import the top-level `organise.js` barrel,
 * not these files directly.
 */

export {
  ORGANISE_REFUSALS,
  ORGANISE_STEP_OUTCOME,
  OrganiseRequestError,
  type OrganiseCounts,
  type OrganiseOptions,
  type OrganisePlan,
  type OrganiseRefusal,
  type OrganiseRefusalCode,
  type OrganiseRequest,
  type OrganiseStep,
  type OrganiseStepKind,
  type OrganiseStepOutcome,
  type UndoPlan,
  type UndoStep,
} from "./types.js";
export { reconcilePlannedMoves } from "./reconcile.js";
export { organiseLibraryItems } from "./run.js";
export { organiseMove, organiseRunMoves, undoOrganiseRun } from "./undo.js";
