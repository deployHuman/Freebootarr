/**
 * Process-local grab policy: resting backoff, stall retries, progress clock,
 * absence streaks and turned-down releases, all over `GrabManagerRuntime`.
 */

import { CLIENT_STATE } from "../../clients/types.js";
import { CONFIG } from "../../config/index.js";
import { MS_PER_DAY } from "../../time.js";
import { GRAB_END_REASON } from "../end-reason.js";
import { retryDelayDays, type ClientObservation } from "../machine.js";
import { DOWNLOAD_STATE, type DownloadState } from "../types.js";
import type { GrabManagerRuntime } from "./runtime.js";

export class GrabPolicy {
  private readonly runtime: GrabManagerRuntime;
  private readonly clock: () => number;

  constructor(runtime: GrabManagerRuntime, clock: () => number) {
    this.runtime = runtime;
    this.clock = clock;
  }

  releaseFailed(releaseId: string): { turnedDown: boolean } {
    if (this.runtime.turnedDown.has(releaseId)) return { turnedDown: false };
    this.runtime.turnedDown.add(releaseId);
    return { turnedDown: true };
  }

  isTurnedDown(releaseId: string): boolean {
    return this.runtime.turnedDown.has(releaseId);
  }

  stallStreakFor(releaseId: string): number {
    return this.runtime.stallRetries.get(releaseId)?.streak ?? 0;
  }

  nextSendAt(releaseId: string): number | null {
    return this.runtime.stallRetries.get(releaseId)?.retryAt ?? null;
  }

  isResting(clientId: string, at: number): boolean {
    const entry = this.runtime.resting.get(clientId);
    return entry !== undefined && entry.until > at;
  }

  markResting(clientId: string): void {
    const failures = (this.runtime.resting.get(clientId)?.failures ?? 0) + 1;
    const backoff = Math.min(
      CONFIG.grab.restBaseMs.default * 2 ** (failures - 1),
      CONFIG.grab.restMaxMs.default,
    );
    this.runtime.resting.set(clientId, { failures, until: this.clock() + backoff });
  }

  noteSent(grabId: string, clientId: string, at: number): void {
    this.runtime.resting.delete(clientId);
    this.runtime.progressMarks.set(grabId, { progress: null, at, elapsedMs: 0 });
  }

  noteAdopted(grabId: string, progress: number | null, at: number): void {
    this.runtime.progressMarks.set(grabId, { progress, at, elapsedMs: 0 });
  }

  noteAbsent(
    grabId: string,
    at: number,
    requiredMisses: number,
    requiredGrace: number,
  ): boolean {
    const streak = this.runtime.absentStreaks.get(grabId) ?? { misses: 0, since: at };
    streak.misses += 1;
    this.runtime.absentStreaks.set(grabId, streak);
    return streak.misses >= requiredMisses && at - streak.since >= requiredGrace;
  }

  clearAbsent(grabId: string): void {
    this.runtime.absentStreaks.delete(grabId);
  }

  settleTerminal(
    grabId: string,
    releaseId: string,
    next: DownloadState,
    reason: string | null,
  ): void {
    // Nothing will observe this grab again, so every per-grab mark goes
    // with it: a manager that keeps one entry per grab ever seen grows
    // without bound, and the history is in the store, not in these maps.
    this.runtime.progressMarks.delete(grabId);
    this.runtime.absentStreaks.delete(grabId);
    // Release-scoped policy state. A stall ending is the exception: the
    // streak recorded below is exactly what the next send waits on, and
    // `noteStallFailure` writes it after this block. Every other ending
    // clears it, because the next attempt of the release starts a new
    // streak rather than continuing an old one.
    if (!(next === DOWNLOAD_STATE.failed && reason === GRAB_END_REASON.stalledTooLong)) {
      this.runtime.stallRetries.delete(releaseId);
    }
    // A release turned down for one bad link stays turned down for as long
    // as its grab is in flight; once that grab has ended, the next attempt
    // re-validates the link instead of carrying the set for ever.
    this.runtime.turnedDown.delete(releaseId);
  }

  settleAfterTransition(
    releaseId: string,
    next: DownloadState,
    reason: string | null,
    at: number,
  ): void {
    if (next === DOWNLOAD_STATE.finished) {
      // A finish clears the stall streak, so the next send is immediate.
      this.runtime.stallRetries.delete(releaseId);
    }
    if (next === DOWNLOAD_STATE.failed && reason === GRAB_END_REASON.stalledTooLong) {
      this.noteStallFailure(releaseId, at);
    }
  }

  /**
   * Time without a progress rise, with the clock frozen while the client
   * cannot answer: time we were asleep or disconnected must never fail a
   * healthy download.
   */
  elapsedSinceProgress(
    grabId: string,
    observation: ClientObservation,
    reachable: boolean,
    at: number,
  ): number {
    const mark = this.runtime.progressMarks.get(grabId);

    // Time spent not downloading is not evidence of a stall: a paused or
    // queued job resumes with its clock where it left off.
    const idle =
      observation.state === CLIENT_STATE.paused || observation.state === CLIENT_STATE.queued;
    if (!reachable || idle) {
      if (mark !== undefined) this.runtime.progressMarks.set(grabId, { ...mark, at });
      return mark?.elapsedMs ?? 0;
    }
    if (mark === undefined) {
      this.runtime.progressMarks.set(grabId, { progress: observation.progress, at, elapsedMs: 0 });
      return 0;
    }

    const advanced =
      observation.progress !== null &&
      (mark.progress === null || observation.progress > mark.progress);
    if (advanced) {
      this.runtime.progressMarks.set(grabId, { progress: observation.progress, at, elapsedMs: 0 });
      return 0;
    }

    const elapsedMs = mark.elapsedMs + Math.max(0, at - mark.at);
    this.runtime.progressMarks.set(grabId, {
      progress: observation.progress ?? mark.progress,
      at,
      elapsedMs,
    });
    return elapsedMs;
  }

  private noteStallFailure(releaseId: string, at: number): void {
    const streak = this.stallStreakFor(releaseId) + 1;
    this.runtime.stallRetries.set(releaseId, { streak, retryAt: at + retryDelayDays(streak) * MS_PER_DAY });
  }
}
