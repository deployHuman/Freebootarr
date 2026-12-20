/**
 * A person's request goes before a background sweep.
 *
 * A scan is thousands of reads on one share, in one process, on one thread
 * pool. A wizard page is a handful of stats. They wait in the same queues
 * unless something says who is first, and what a person sees when the sweep is
 * ahead of them is a page that calls their folder broken: on a real deployment
 * a listing that touched no network at all took seconds while a scan ran, and
 * the setup wizard timed out twice in one visit.
 *
 * So the sweep asks before it starts a read. A page holds the gate for as long
 * as it is working, and the scan's next read waits for it. Nothing is
 * cancelled, nothing is reordered mid-read: the reads already in flight finish,
 * and no new ones start until the person's request has been served.
 *
 * Two properties matter more than fairness.
 *
 * **The sweep is never starved.** A hold that is never released — a client that
 * disappears mid-request — delays a read by at most `library.foreground_resume_ms`
 * and never blocks it. A gate that can deadlock a scan is worse than a slow page.
 *
 * **A hold is a counter, not a lock.** Pages overlap, and the sweep resumes
 * when the last one finishes. Holding a real lock here would let one wedged
 * request stop a scan for as long as it lived.
 */

import { CONFIG } from "./config/index.js";

/**
 * How long a hold may delay the sweep before the sweep goes ahead anyway.
 *
 * Passed in, not read here: this is called once per file, and `effectiveSettings()`
 * reads the database. The scan resolves `library.foreground_resume_ms` once per
 * run and closes over it, which keeps the number honest and off the hot path.
 */
export function resumeBound(value: number | undefined): number {
  const fallback = CONFIG.library.foregroundResumeMs.default;
  if (value === undefined || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(Math.max(Math.floor(value), CONFIG.library.foregroundResumeMs.min ?? fallback), CONFIG.library.foregroundResumeMs.max ?? fallback);
}

/**
 * How often a waiting scan re-checks. Small enough that a page arrives to an
 * almost-idle process, large enough that waiting costs nothing while it does.
 */
const POLL_MS = 25;

let holders = 0;

/**
 * Mark a foreground operation as running. The returned function is idempotent,
 * so a caller can release in a `finally` without tracking whether it already
 * did.
 */
export function holdForeground(): () => void {
  holders += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holders = Math.max(0, holders - 1);
  };
}

/** Whether a person's request is being served right now. */
export function foregroundBusy(): boolean {
  return holders > 0;
}

/**
 * The scan's checkpoint. Returns immediately when nobody is waiting on us, and
 * otherwise waits for the page — but never longer than `FOREGROUND_RESUME_MS`,
 * because a sweep that stops for good is a worse outcome than a slow wizard.
 */
export async function pauseWhileForeground(resumeWithinMs: number = CONFIG.library.foregroundResumeMs.default): Promise<void> {
  if (holders === 0) return;
  const deadline = Date.now() + resumeBound(resumeWithinMs);
  while (holders > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}
