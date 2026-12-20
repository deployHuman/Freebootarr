import { ACTION, OUTCOME } from "../domain.js";
import { DOWNLOAD_STATE } from "../downloads/types.js";
import {
  countGrabAttempts,
  selectLatestGrabAttemptOutcome,
  selectLiveGrabForRelease,
  selectNewestDecisionId,
} from "../persist/decisions.js";
import { searchResultRef } from "../search/ref.js";
import { normaliseRelease } from "./release.js";
import type { ReleaseIdentity, ReleaseIdentityInput } from "./types.js";

/**
 * What the acquisition ledger knows about one release.
 *
 * `allowed` is the only verdict that lets a candidate through; a refusal always
 * names the evidence that produced it, because the rule is that a rejection is
 * recorded rather than silently dropped.
 */
export type ReleaseLedgerStatus =
  | "allowed"
  | "already_grabbed"
  | "already_imported"
  | "attempts_exhausted";

export type ReleaseSkipReason = Exclude<ReleaseLedgerStatus, "allowed">;

export interface ReleaseLedgerVerdict {
  readonly release: ReleaseIdentity;
  readonly status: ReleaseLedgerStatus;
  /** Null when allowed; otherwise the code a recorded reason carries. */
  readonly reasonCode: ReleaseSkipReason | null;
  /** The decision that is the evidence for the verdict, when there is one. */
  readonly decisionId: number | null;
  /** Failed attempts recorded for this release; compared with `attemptBound`. */
  readonly attempts: number;
  readonly attemptBound: number;
}

export interface ReleaseLedgerOptions {
  /**
   * The configured attempt ceiling (`settings.downloads.attempts`). Required:
   * defaults belong to `config/`, and this module must not invent one.
   */
  readonly attemptBound: number;
}

/**
 * The latest recorded transition of any grab that was approved by a decision
 * carrying this identity. Null when the identity has no grab yet.
 */
function latestAttemptOutcome(identity: string): string | null {
  return (
    selectLatestGrabAttemptOutcome({
      where: ["decisions.release_identity = ?"],
      params: [identity],
    }) ?? null
  );
}

/**
 * Failed send attempts recorded for the identity.
 *
 * One failed grab writes one `failed` transition (the client failover that
 * preceded it is a run of `queued` rows), so this counts failed sends, not
 * client probes. That is the counter the attempt bound is applied to.
 * `vanished` and `cleaned` are deliberately not counted: they mean the client
 * forgot the job or removed it, which is not proof the release failed, and
 * re-sending a reportedly-missing job could duplicate a download.
 */
function failedAttempts(identity: string): number {
  return countGrabAttempts({
    where: ["decisions.release_identity = ?", `grab_attempts.outcome = '${DOWNLOAD_STATE.failed}'`],
    params: [identity],
  });
}

/**
 * The decision that approved or grabbed this identity, newest first.
 *
 * A discovery decision does not count: an RSS pass records every candidate it
 * scores with action `search` and outcome `published` on each run without
 * grabbing anything, and the wanted store already dedupes that promotion. The
 * ledger blocks the actions that *send*: a decision recorded with action
 * `grab`, or one that ended `approved`.
 *
 * A rejected or deferred grab decision is not evidence either — the RSS skip
 * itself is one — otherwise a refusal would re-approve itself on the next pass
 * instead of leaving the original approval as the answer.
 */
function approvalEvidence(identity: string): number | null {
  return (
    selectNewestDecisionId({
      where: [
        "decisions.release_identity = ?",
        `(decisions.outcome = '${OUTCOME.approved}'` +
          ` OR (decisions.action = '${ACTION.grab}'` +
          ` AND decisions.outcome IN ('${OUTCOME.published}','${OUTCOME.approved}')))`,
      ],
      params: [identity],
    }) ?? null
  );
}

/**
 * The decision behind a committed import of this identity.
 *
 * Two evidences are accepted because the pipeline writes them at different
 * moments and either one is proof the bytes arrived: a library row placed under
 * the decision, or a grab whose import row reached `committed`.
 */
function importEvidence(identity: string): number | null {
  return (
    selectNewestDecisionId({
      where: [
        "decisions.release_identity = ?",
        "(EXISTS (SELECT 1 FROM library_entries l" +
          " WHERE l.decision_id = decisions.id)" +
          " OR EXISTS (SELECT 1 FROM grabs g" +
          " JOIN imports i ON i.grab_id = g.id" +
          " WHERE g.decision_id = decisions.id AND i.state = 'committed'))",
      ],
      params: [identity],
    }) ?? null
  );
}

/**
 * Ask the ledger whether a release may be grabbed again.
 *
 * The answer, in order:
 *
 * 1. **Imported** — a library row or a committed import for the identity. Never
 *    grabbed again; the bytes are already there.
 * 2. **No approval** — nothing approved or grabbed this identity, so it is new.
 *    (A `published` discovery decision is not an approval; see
 *    `approvalEvidence`.)
 * 3. **Approved, last attempt failed** — retry while the number of failed
 *    attempts is below the configured bound, then `attempts_exhausted`. A
 *    failure that has not reached the bound is deliberately not a block: a
 *    tracker hiccup must not cost a release forever, which is why Sonarr's
 *    unbounded re-grab loop and a permanent block are both wrong. Only an
 *    explicit `failed` transition is retryable; a vanished or cleaned job is
 *    not proof the release was bad.
 * 4. **Approved, anything else** — `already_grabbed`. A grab that is queued,
 *    downloading, stalled or finished is in flight or waiting on import; a
 *    second RSS pass must not start it again.
 *
 * Backward compatibility, twice over. A release with neither a hash nor a guid
 * has **unknown** identity and is allowed: a null key is not a match, because
 * every guid-less release from one indexer would otherwise collapse into one
 * key and the first of them would block the rest. A decision row written before
 * `release_identity` existed is the same unknown — its column is NULL, and
 * `release_identity = ?` never matches NULL in SQL — so an old row can never
 * be mistaken for evidence about a new release.
 */
export function releaseLedgerVerdict(
  release: ReleaseIdentityInput,
  options: ReleaseLedgerOptions,
): ReleaseLedgerVerdict {
  const bound = options?.attemptBound;
  if (!Number.isSafeInteger(bound) || bound < 1) {
    throw new TypeError("attemptBound must be a positive integer");
  }

  const record = normaliseRelease(release);
  const verdict = (
    status: ReleaseLedgerStatus,
    extra: { decisionId?: number | null; attempts?: number } = {},
  ): ReleaseLedgerVerdict => ({
    release: record,
    status,
    reasonCode: status === "allowed" ? null : status,
    decisionId: extra.decisionId ?? null,
    attempts: extra.attempts ?? 0,
    attemptBound: bound,
  });

  if (record.identity === null) return verdict("allowed");

  const imported = importEvidence(record.identity);
  if (imported !== null) return verdict("already_imported", { decisionId: imported });

  const approved = approvalEvidence(record.identity);
  const reference =
    record.guid !== null && record.guid.length > 0
      ? searchResultRef(record.indexerId, record.guid)
      : null;
  // A live grab row for the candidate reference is proof of a download even
  // when no decision approved it (an older manual grab) or when a later retry
  // failed on the duplicate the client already held.
  if (reference !== null && selectLiveGrabForRelease(reference) !== undefined) {
    return verdict("already_grabbed", { decisionId: approved ?? null, attempts: 0 });
  }
  if (approved === null) return verdict("allowed");

  const latest = latestAttemptOutcome(record.identity);
  const attempts = failedAttempts(record.identity);
  if (latest === DOWNLOAD_STATE.failed) {
    if (attempts >= bound) {
      return verdict("attempts_exhausted", { decisionId: approved, attempts });
    }
    return verdict("allowed", { decisionId: approved, attempts });
  }
  return verdict("already_grabbed", { decisionId: approved, attempts });
}
