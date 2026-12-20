/**
 * The one place the stored `logs.*` settings are pushed into the running
 * logger process.
 *
 * This is composition, not routing: the root logger is built before a settings
 * row can be read, so something has to reconcile the two after every write.
 * It lived in `app.ts` for a while, which made the HTTP router the owner of a
 * logging policy — the route only needs to say "the settings changed, apply
 * them".
 *
 * What can be applied live, and what cannot, is decided here:
 *
 * - the level and the flush cadence belong to a running tree and are pushed in;
 * - rotation state lives inside the file sink, so bounds that change after it
 *   started cannot be swapped under an open file — that says so out loud once
 *   per distinct set instead of leaving an operator to wonder why the number in
 *   the dashboard did nothing;
 * - turning the sink off also waits for the next start.
 *
 * A logger knob is never a reason to fail a settings write, so a failure here
 * is swallowed by the caller: the request that changed the setting still gets
 * its answer.
 */

import {
  BYTES_PER_MB,
  enableFileSink,
  effectiveSettings,
  fileSinkActive,
  loggerFor,
  setRootFlushInterval,
  setRootLogLevel,
} from "@freebootarr/core";

/**
 * The last restart-needed notice, so saving the same value twice does not
 * repeat it. The sink is unchanged in between, so the second line would say
 * nothing new.
 */
let fileSinkNotice: string | null = null;

export function applyLogSettings(): void {
  try {
    const logs = effectiveSettings().logs;
    setRootLogLevel(logs.level);
    setRootFlushInterval(logs.flush_interval_ms);

    if (!logs.file_enabled) {
      if (fileSinkActive() && fileSinkNotice !== "off") {
        fileSinkNotice = "off";
        loggerFor("logs").warn(
          "the file log is still writing; turning it off takes effect at the next start",
        );
      }
      return;
    }

    const applied = enableFileSink({
      maxBytes: logs.file_max_mb * BYTES_PER_MB,
      maxFiles: logs.file_max_files,
      rotateDays: logs.file_rotate_days,
      retentionDays: logs.file_retention_days,
    });
    const wanted = JSON.stringify([
      logs.file_max_mb,
      logs.file_max_files,
      logs.file_rotate_days,
      logs.file_retention_days,
    ]);
    if (applied.enabled && applied.boundsChanged === true && fileSinkNotice !== wanted) {
      fileSinkNotice = wanted;
      loggerFor("logs").warn(
        "the file log keeps the rotation it started with until the next start",
        {
          file_max_mb: logs.file_max_mb,
          file_max_files: logs.file_max_files,
          file_rotate_days: logs.file_rotate_days,
          file_retention_days: logs.file_retention_days,
        },
      );
    } else if (applied.enabled && applied.boundsChanged !== true) {
      // Back on the bounds the sink runs with: the next change is news again.
      fileSinkNotice = null;
    }
  } catch {
    // A logger knob is never a reason to fail a settings write.
  }
}
