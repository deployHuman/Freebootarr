/**
 * What a grab must prove before it becomes a download.
 *
 * A grab is the one action in the product that puts bytes on disk that nobody
 * has reviewed. Two facts make it safe to take from an automated caller:
 *
 * 1. **A decision approved it.** The decision record names the release it
 *    judged, so "approved" is not a mood — it is a row with a verdict, a gate
 *    and the reasons. A grab that names no decision is a force-download, and
 *    whether that is allowed is the operator's switch, not this module's
 *    opinion.
 * 2. **It is the release that decision judged.** An approval is not a licence
 *    to fetch something else: a caller that passes the id of an approved
 *    decision and the link of a different release has confused a permission
 *    with a capability. The check refuses contradictory facts and, when
 *    approval is required, needs an exact hash or a trusted indexer reference.
 *
 * This module is deliberately pure: it takes the decision row and the request's
 * facts and returns a verdict with a code. The route turns the code into a
 * status, and the record keeps the refusal.
 */

import type { Decision } from "../decisions.js";
import { OUTCOME } from "../domain.js";

export const GRAB_REFUSAL_CODES = [
  "approval-required",
  "decision-not-approved",
  "decision-has-no-release",
  "release-mismatch",
  "release-identity-unverified",
  "previous-send-pending",
  "rate-limited",
] as const;
export type GrabRefusalCode = (typeof GRAB_REFUSAL_CODES)[number];

export function isGrabRefusalCode(value: unknown): value is GrabRefusalCode {
  return typeof value === "string" && (GRAB_REFUSAL_CODES as readonly string[]).includes(value);
}

/** The facts a grab request carries that a decision may also know. */
export interface GrabFacts {
  readonly releaseId: string;
  /** Null when the caller did not state a size. */
  readonly sizeBytes: number | null;
  /** Parsed from a magnet or supplied by the resolving adapter; otherwise null. */
  readonly infoHash: string | null;
  /** Only the adapter that returned the link can supply these facts. */
  readonly source?: {
    readonly indexerId: string;
    readonly guid: string;
    readonly reference: string;
  };
}

export interface GrabApprovalVerdict {
  readonly ok: boolean;
  readonly code: GrabRefusalCode | null;
  readonly message: string | null;
  /** The decision the grab may link, when there is one. */
  readonly decisionId: number | null;
  /** True when the grab has no decision and the operator allows that. */
  readonly unapproved: boolean;
}

function verdict(
  ok: boolean,
  code: GrabRefusalCode | null,
  message: string | null,
  decisionId: number | null,
  unapproved = false,
): GrabApprovalVerdict {
  return { ok, code, message, decisionId, unapproved };
}

/**
 * `decision` is the row the caller named, or null when it named none.
 *
 * `requireApproval` is the operator's switch: on, a grab without a decision is
 * refused; off, it proceeds and is recorded as unapproved by the route.
 */
export function checkGrabApproval(
  decision: Decision | null,
  facts: GrabFacts,
  options: { readonly requireApproval: boolean },
): GrabApprovalVerdict {
  if (decision === null) {
    return options.requireApproval
      ? verdict(
          false,
          "approval-required",
          "this server requires an approved decision for every grab; " +
            "evaluate the release first, or turn acquisition.require_approval off deliberately",
          null,
        )
      : verdict(true, null, null, null, true);
  }

  if (decision.outcome !== OUTCOME.approved) {
    return verdict(
      false,
      "decision-not-approved",
      `decision ${String(decision.id)} is ${decision.outcome}; only an approved decision may send a release`,
      decision.id,
    );
  }

  const release = decision.release;
  if (release === null) {
    return verdict(
      false,
      "decision-has-no-release",
      `decision ${String(decision.id)} did not judge a release, so it cannot authorise a send`,
      decision.id,
    );
  }

  const decidedHash = release.infoHash;
  if (facts.infoHash !== null && decidedHash !== null && facts.infoHash !== decidedHash) {
    return verdict(
      false,
      "release-mismatch",
      `the link is ${facts.infoHash}, but decision ${String(decision.id)} approved ${decidedHash}`,
      decision.id,
    );
  }

  const decidedSize = release.sizeBytes;
  if (facts.sizeBytes !== null && decidedSize !== null && facts.sizeBytes !== decidedSize) {
    return verdict(
      false,
      "release-mismatch",
      `the release is ${String(facts.sizeBytes)} bytes, but decision ${String(decision.id)} ` +
        `approved ${String(decidedSize)} bytes`,
      decision.id,
    );
  }

  const matchesHash = decidedHash !== null && facts.infoHash === decidedHash;
  const source = facts.source;
  const matchesSource = source !== undefined && release.indexerId === source.indexerId &&
    (release.guid === source.guid || release.guid === source.reference);
  if (options.requireApproval && !matchesHash && !matchesSource) {
    return verdict(
      false,
      "release-identity-unverified",
      `the release could not be matched to decision ${String(decision.id)}; ` +
        "use the approved indexer result or a magnet with the approved hash",
      decision.id,
    );
  }

  return verdict(true, null, null, decision.id);
}
