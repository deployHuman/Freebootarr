import { num, bool } from "./spec.js";

/** Grab lifecycle: retries, rests and the stall clock. */
export const grab = Object.freeze({
  attempts: num(
    "downloads.attempts",
    5,
    1,
    50,
    "How many clients one grab may try before a decision.",
    "count",
  ),
  stallHours: num(
    "downloads.stall_hours",
    6,
    1,
    168,
    "No progress for this long marks a download stalled.",
    "hours",
  ),
  failHours: num(
    "downloads.fail_hours",
    24,
    1,
    720,
    "A stalled download fails after this long.",
    "hours",
  ),
  seedGoalRatio: num(
    "downloads.seed_goal_ratio",
    1,
    0,
    100,
    "Ratio a torrent must reach before removal.",
    "ratio",
  ),
  deleteFilesAfterImport: bool(
    "downloads.delete_files_after_import",
    false,
    "Delete the download's files once import commits.",
  ),
  restBaseMs: num(null, 60_000, 1_000, 600_000, "First rest for a client that refused."),
  restMaxMs: num(null, 30 * 60_000, 1_000, 24 * 60 * 60_000, "Cap on that rest."),
  absentMisses: num(null, 3, 1, 100, "Absent reads before a job is called removed."),
  vanishGraceMs: num(null, 10 * 60_000, 0, 24 * 60 * 60_000, "How long those reads must span."),
  sentGraceMs: num(null, 2 * 60_000, 0, 24 * 60 * 60_000, "Shorter grace for a just-sent job."),
});

/**
 * What a grab must prove, and how often one may happen.
 *
 * A grab is the action that puts bytes on disk nobody reviewed, and the one
 * route an automated caller can hit in a loop. Two independent guards, both
 * settings because both answers are policy:
 *
 * - **Approval.** On, every grab must name an approved decision that judged
 *   that release. Off, a force-grab is allowed and recorded as unapproved;
 *   the record still shows it, which is what makes the switch honest.
 * - **A durable window.** The count is over `grabs.created_at`, so a restart
 *   does not reset it and a bug that retries cannot run all night. Zero
 *   disables the limit; the default is generous for one operator and small
 *   enough that a loop is caught in the first minute.
 */
export const acquisition = Object.freeze({
  requireApproval: bool(
    "acquisition.require_approval",
    false,
    "Refuse a grab that names no approved decision. Off allows a force-download, which is recorded as unapproved.",
  ),
  grabLimit: num(
    "acquisition.grab_limit",
    20,
    0,
    1_000,
    "Grabs allowed inside the window before the route answers 429; 0 disables the limit.",
    "count",
  ),
  grabWindowMinutes: num(
    "acquisition.grab_window_minutes",
    60,
    1,
    1_440,
    "The window the grab limit is counted over.",
    "minutes",
  ),
});
