/**
 * Candidate evaluation, report shaping and attempt bookkeeping for the wanted
 * acquisition pass.
 *
 * The orchestrator (`acquire.ts`) owns the loop, the transport calls and the
 * public surface; the helpers here turn a wanted item plus its search results
 * into ranked candidates, decisions and report rows. They never import the
 * orchestrator, so the dependency edge stays one-way.
 */

export { candidatePreview, evaluateCandidates } from "./acquire-evaluate-candidates.js";
export type { CandidateEvaluation, EvaluatedCandidate } from "./acquire-evaluate-candidates.js";
export {
  wantedAcquireFallbacksOf,
  wantedAcquireQueryOf,
  wantedAcquireSearchRequestOf,
  wantedAcquireTextFallbackRequestOf,
} from "./acquire-evaluate-query.js";
export type {
  WantedAcquireFallback,
  WantedAcquireQuery,
} from "./acquire-evaluate-query.js";
export {
  failedReport,
  reportFromEvaluation,
  summarize,
  zeroTotals,
} from "./acquire-evaluate-report.js";
export {
  cooldownActive,
  journalAttempt,
  selectTargets,
} from "./acquire-evaluate-select.js";
