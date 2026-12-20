/**
 * The one state machine every client is judged by, and the removal policy
 * that guards deleting files.
 *
 * Pure: no clock, no store, no client. `elapsedMs` is the time the download
 * has spent without a progress rise, measured by the caller, so the same
 * function can be replayed from a test with no waiting. Time we were asleep or
 * disconnected is excluded by the caller, which is why an unreachable client
 * is not an observation.
 */

import { CLIENT_STATE, type ClientState } from "../clients/types.js";
import { CONFIG } from "../config/index.js";
import { GRAB_END_REASON } from "./end-reason.js";
import { DOWNLOAD_STATE, isTerminalDownloadState, type DownloadState } from "./types.js";

/**
 * What one poll saw.
 *
 * `absent` is reserved for "the client answered and has no such job". A client
 * that could not answer is encoded as `UNREACHABLE_OBSERVATION`
 * (present with no state): it must never look like a removal.
 */
export interface ClientObservation {
  readonly present: boolean;
  readonly state: ClientState | null;
  readonly progress: number | null;
}

export const ABSENT_OBSERVATION: ClientObservation = Object.freeze({
  present: false,
  state: null,
  progress: null,
});

export const UNREACHABLE_OBSERVATION: ClientObservation = Object.freeze({
  present: true,
  state: null,
  progress: null,
});

export interface StallPolicy {
  /** No progress rise for this long makes a download stalled. Default six hours. */
  readonly stallAfterMs?: number;
  /** A stall this old is a failure. Default twenty-four hours. */
  readonly failAfterMs?: number;
}

const HOUR_MS = 60 * 60 * 1000;

/** Derived from config, so the settings page and this default cannot disagree. */
export const DEFAULT_STALL_POLICY: Required<StallPolicy> = Object.freeze({
  stallAfterMs: CONFIG.grab.stallHours.default * HOUR_MS,
  failAfterMs: CONFIG.grab.failHours.default * HOUR_MS,
});

export function resolveStallPolicy(policy: StallPolicy = {}): Required<StallPolicy> {
  const stallAfterMs = Math.max(0, policy.stallAfterMs ?? DEFAULT_STALL_POLICY.stallAfterMs);
  const failAfterMs = Math.max(
    stallAfterMs,
    policy.failAfterMs ?? DEFAULT_STALL_POLICY.failAfterMs,
  );
  return { stallAfterMs, failAfterMs };
}

export interface TransitionResult {
  readonly next: DownloadState;
  readonly reason: string | null;
}

/**
 * Absent after any recorded observation is worded as a removal, not a
 * failure: a person deleted the job, and calling that a failed release would
 * trigger a re-search nobody asked for.
 */
export function transition(
  state: DownloadState,
  observation: ClientObservation,
  policy: StallPolicy,
  elapsedMs: number,
): TransitionResult {
  if (isTerminalDownloadState(state)) {
    return { next: state, reason: null };
  }

  // A client that cannot answer is not an observation. Inconsistent shapes
  // (no job but a state) are equally unreadable, so they hold the state too.
  if (
    (!observation.present && observation.state !== null) ||
    (observation.present && observation.state === null)
  ) {
    return { next: state, reason: GRAB_END_REASON.clientUnreachable };
  }

  if (!observation.present) {
    return {
      next: DOWNLOAD_STATE.vanished,
      reason:
        state === DOWNLOAD_STATE.sent ? GRAB_END_REASON.neverSeen : GRAB_END_REASON.removed,
    };
  }

  const observed = observation.state;
  if (observed === null) {
    return { next: state, reason: GRAB_END_REASON.clientUnreachable };
  }
  if (observed === CLIENT_STATE.failed) {
    return { next: DOWNLOAD_STATE.failed, reason: GRAB_END_REASON.clientFailed };
  }
  if (observed === CLIENT_STATE.finished) {
    return { next: DOWNLOAD_STATE.finished, reason: GRAB_END_REASON.finished };
  }
  if (observed === CLIENT_STATE.paused) {
    // A pause is deliberate; time spent paused is not evidence of a stall, so
    // the caller freezes the progress clock on this observation.
    return { next: DOWNLOAD_STATE.paused, reason: GRAB_END_REASON.paused };
  }

  const limits = resolveStallPolicy(policy);
  const measurable = observation.progress !== null;
  const noProgress = measurable && elapsedMs >= limits.stallAfterMs;

  if (state === DOWNLOAD_STATE.stalled) {
    if (!measurable) {
      return { next: DOWNLOAD_STATE.stalled, reason: GRAB_END_REASON.noProgress };
    }
    if (!noProgress) {
      return { next: DOWNLOAD_STATE.downloading, reason: GRAB_END_REASON.progressResumed };
    }
    if (elapsedMs >= limits.failAfterMs) {
      return { next: DOWNLOAD_STATE.failed, reason: GRAB_END_REASON.stalledTooLong };
    }
    return { next: DOWNLOAD_STATE.stalled, reason: GRAB_END_REASON.noProgress };
  }

  // One quiet sample becomes a stall; failing needs a second look at a stall
  // that is already past the act window.
  if (noProgress) {
    return { next: DOWNLOAD_STATE.stalled, reason: GRAB_END_REASON.noProgress };
  }

  return {
    next: observed === CLIENT_STATE.queued ? DOWNLOAD_STATE.queued : DOWNLOAD_STATE.downloading,
    reason: null,
  };
}

export interface RemovalContext {
  readonly state: DownloadState;
  /** False for a finished torrent that has not reached its ratio/time goal. */
  readonly seedingGoalMet: boolean;
  /** True when an import put these files in the library. */
  readonly libraryLinked: boolean;
  /** True when the client itself reported the failure. */
  readonly failedByClient: boolean;
  /** Why the download ended, when it did. A stall is not bad data. */
  readonly endReason?: string | null;
}

/**
 * Whether asking the client to delete the files is safe.
 *
 * Deletion is irreversible, so every guard is a veto and the default is "not
 * yet". Removal of our record is a separate, always-allowed step.
 */
export function shouldDeleteFiles(context: RemovalContext): boolean {
  if (context.libraryLinked) return false;
  if (context.failedByClient) return false;
  // A stall is a connection symptom, not bad data; the files may still be good.
  if (context.state === DOWNLOAD_STATE.stalled) return false;
  if (context.endReason === GRAB_END_REASON.stalledTooLong) return false;
  // Nothing is left to ask a client for, and a cleaned job is already gone.
  if (context.state === DOWNLOAD_STATE.vanished || context.state === DOWNLOAD_STATE.cleaned) {
    return false;
  }
  // Early removal of a finished torrent costs ratio on private trackers.
  if (context.state === DOWNLOAD_STATE.finished && !context.seedingGoalMet) return false;
  return true;
}

/** Whether a torrent has reached the configured ratio; zero means no goal. */
export function seedingGoalMet(ratio: number | null, goalRatio: number): boolean {
  if (!Number.isFinite(goalRatio) || goalRatio <= 0) return true;
  return ratio !== null && Number.isFinite(ratio) && ratio >= goalRatio;
}

/**
 * Days to wait before re-sending a release whose previous grab stalled:
 * 1, 2, 4, then a week. A stall is evidence about the swarm or the
 * connection, not about the release, so it never turns the release down.
 */
export function retryDelayDays(attempt: number): number {
  if (!Number.isFinite(attempt) || attempt < 1) return 1;
  const tries = Math.floor(attempt);
  if (tries <= 1) return 1;
  if (tries === 2) return 2;
  if (tries === 3) return 4;
  return 7;
}
