/**
 * Decision records: every candidate the engine considered, including the ones
 * it rejected.
 *
 * Components are stored **pre-weight** (`{"chart":0,"relevance":0.62,...}`) so
 * `Σ wᵢ·cᵢ` over the stored values reproduces the stored score exactly. That is
 * what makes re-scoring with new weights a client-side computation instead of a
 * re-run. Rejections are first-class rows: a rejected decision must carry a
 * gate, which is what makes "why wasn't this grabbed?" answerable in SQL.
 *
 * Writes are atomic: `recordDecisions` validates every item before the first
 * INSERT, so one bad item cannot leave rows behind without their
 * `decision.recorded` events.
 *
 * A decision may also carry the **release it judged** — `indexerId`, `guid`,
 * `infoHash` and size — and a derived `release_identity` key. That key is the
 * acquisition ledger: without it the same release comes back on the next RSS
 * pass after it failed or was imported, which is exactly the re-grab loop the
 * surveyed applications report (Sonarr #8663, #9320, #9283; Lidarr #4342).
 * `releaseIdentity` is the only place the key is built, and it reuses the
 * shared hash normaliser rather than a second copy of the rule that fixed the
 * lowercase-hash re-grab (Lidarr #6187, `search/identity.ts`).
 */

// Re-exported so existing callers keep one import path; the implementation is
// pure and lives beside its second caller.
export { scoreComponents } from "./score.js";

export type {
  Decision,
  DecisionInput,
  DecisionQuality,
  DecisionReason,
  ReleaseIdentity,
  ReleaseIdentityInput,
  ReleaseIdentityTier,
} from "./decisions/types.js";
export { normaliseRelease, releaseIdentity } from "./decisions/release.js";
export { validateComponents, recencyComponent } from "./decisions/components.js";
export { recordDecision, recordDecisions } from "./decisions/persistence.js";
export { getDecision, queryDecisions } from "./decisions/query.js";
export type {
  ReleaseLedgerOptions,
  ReleaseLedgerStatus,
  ReleaseLedgerVerdict,
  ReleaseSkipReason,
} from "./decisions/ledger.js";
export { releaseLedgerVerdict } from "./decisions/ledger.js";
