/**
 * What a failed add means for failover: a definite refusal may try another
 * client; an unknown outcome must not.
 */

import { ClientError, type ClientErrorKind } from "../../clients/types.js";

const MAY_HAVE_LANDED: symbol = Symbol.for("freebootarr.downloads.mayHaveLanded");

/**
 * Marks an add() failure as "the request may have reached the client".
 *
 * An adapter sets `ClientError.mayHaveLanded` itself when it knows the request
 * was sent; this helper exists for callers and tests that construct the error
 * directly. The two outcomes need opposite reactions — a refusal may fail over,
 * an unknown outcome must not.
 */
export function markUnknownOutcome<T extends ClientError>(error: T): T {
  Object.defineProperty(error, MAY_HAVE_LANDED, {
    value: true,
    enumerable: false,
    configurable: true,
  });
  return error;
}

export function isUnknownOutcome(error: unknown): boolean {
  if (!ClientError.is(error) || error.kind !== "unavailable") return false;
  if (error.mayHaveLanded) return true;
  const probe = error as unknown as Record<symbol, unknown>;
  return probe[MAY_HAVE_LANDED] === true;
}

/**
 * A refusal the client definitely made, so nothing landed and another client
 * may take the release. `rate-limited` is absent on purpose: a throttle says
 * nothing about whether the job was accepted, so it is treated as unknown and
 * left to reconcile.
 */
export const DEFINITE_REFUSAL_KINDS: readonly ClientErrorKind[] = Object.freeze([
  "auth",
  "unavailable",
  "rejected",
  "no-category",
  "unsupported",
]);

export function isDefiniteRefusal(error: unknown): error is ClientError {
  if (!ClientError.is(error)) return false;
  if (isUnknownOutcome(error)) return false;
  return DEFINITE_REFUSAL_KINDS.includes(error.kind);
}

/** An older pending send has no safely identifiable grab to return. */
export class PendingSendError extends Error {
  readonly code = "previous-send-pending";

  constructor() {
    super("a previous send is still awaiting reconciliation; no new download was sent");
    this.name = "PendingSendError";
  }
}
