import { num, bool, en } from "./spec.js";
import { LOG_LEVELS } from "../logs/types.js";

/** Diagnostics. */
export const logs = Object.freeze({
  /**
   * The development posture: `debug` while the product is being built, so a
   * finding is caught rather than inferred. The queue carries the decision to
   * turn it back to `info` before a release; the file retention below keeps a
   * week of `debug` to a few megabytes.
   */
  level: en(
    "logs.level",
    "debug",
    [...LOG_LEVELS],
    "Records below this level are dropped before a stack is captured. The default is debug while the product is in development.",
  ),
  retentionDays: num(
    "logs.retention_days",
    14,
    1,
    365,
    "Diagnostic rows older than this are pruned.",
    "days",
  ),
  maxRows: num(
    "logs.max_rows",
    200_000,
    1_000,
    10_000_000,
    "Hard row cap; oldest go first.",
    "count",
  ),
  flushIntervalMs: num(
    "logs.flush_interval_ms",
    1_000,
    100,
    60_000,
    "Batch interval.",
    "milliseconds",
  ),
  fileEnabled: bool(
    "logs.file_enabled",
    true,
    "Also write JSONL beside the database, rotated weekly into gzip archives.",
  ),
  fileMaxMb: num(
    "logs.file_max_mb",
    10,
    1,
    1_024,
    "Rotate the JSONL file at this size.",
    "megabytes",
  ),
  fileMaxFiles: num(
    "logs.file_max_files",
    5,
    1,
    50,
    "How many rotated files to keep; the retention days below may prune sooner.",
    "count",
  ),
  fileRotateDays: num(
    "logs.file_rotate_days",
    7,
    1,
    90,
    "Days a live JSONL file stays open before it is closed into a gzip archive.",
    "days",
  ),
  fileRetentionDays: num(
    "logs.file_retention_days",
    30,
    1,
    3_650,
    "Days a rotated log archive is kept before it is deleted.",
    "days",
  ),
  /** Structural: how many records go into one transaction. Not a policy knob. */
  batchSize: num(null, 200, 1, 100_000, "Records written in one transaction."),
  /** Structural: how often the retention sweep runs; the bounds are settings. */
  retentionIntervalMs: num(
    null,
    60_000,
    1_000,
    3_600_000,
    "How often the log table is pruned.",
    "milliseconds",
  ),
});
