/**
 * The import-poll job's public summary shape and the resolved-settings alias
 * its modules share.
 */

import type { effectiveSettings } from "@freebootarr/core";

export type ImportPollSettings = ReturnType<typeof effectiveSettings>;

/** One grab's dry-run plan, reduced to the two counts a tick summary can hold. */
export interface ImportPollPlanView {
  readonly grabId: string;
  readonly steps: number;
  readonly refusals: number;
}

/** A grab whose import could not be completed, and why. */
export interface ImportPollFailureView {
  readonly grabId: string;
  readonly reason: string;
}

/** What one tick's `.held` sweep did; counts, because a silent delete is the bug. */
export interface ImportPollHeldSweepView {
  readonly removed: number;
  readonly kept: number;
  readonly refused: number;
  readonly warnings: number;
}

export interface ImportPollSummary {
  readonly wired: boolean;
  readonly reason?: string;
  /** Finished grabs that carry both a decision and a client item. */
  readonly candidates?: number;
  readonly imported: number;
  readonly refused: number;
  readonly skipped?: number;
  /** Present in dry-run mode only: what each candidate would place. */
  readonly plans?: readonly ImportPollPlanView[];
  readonly errors?: readonly ImportPollFailureView[];
  /** What the run's `.held` sweep did; absent when the sweep could not run. */
  readonly heldSweep?: ImportPollHeldSweepView;
  /** Finished client downloads matching a wanted item without an approved grab. */
  readonly outsideMatches?: number;
  /** Non-fatal failures, including a sweep failure; they never fail the tick. */
  readonly warnings?: readonly string[];
}
