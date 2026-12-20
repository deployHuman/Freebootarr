/**
 * The one planner: a snapshot plus the operator's choices becomes a plan.
 *
 * It is pure and it never carries a secret value. The reader cannot obtain one
 * (the app masks them); an operator-supplied secret appears only as "not a
 * need" here, and the apply reads it from `choices` for the one create call.
 *
 * Provider descriptors are the source of truth for which settings and secrets
 * a row accepts. The mapping tables in `sources.ts` only say which source field
 * feeds which target field, so adding an adapter never edits this file.
 */

export { composeClientBaseUrl, composeIndexerBaseUrl } from "./plan/primitives.js";
export { defaultArrChoices } from "./plan/context.js";
export type { ArrExistingProvider, ArrPlanContext } from "./plan/context.js";
export { planArrImport } from "./plan/entry.js";
