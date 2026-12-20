/**
 * SQLite sink for the diagnostic log.
 *
 * Writing here is legal only because the sink lives in the same process as the
 * database writer. A worker must never open the file — it would be a second
 * writer across another uid — and instead POSTs records to the server through
 * an HTTP implementation of `LogSink`.
 *
 * The sink is deliberately unthrowing: a full disk or a closed handle costs
 * diagnostic rows, never a request. A failed batch is counted and reported once
 * as a `warn` on the next successful flush, so the loss is visible in the log
 * that survived.
 */

import { CONFIG } from "../config/index.js";
import { describeError } from "../errors.js";
import { integerOption } from "./numbers.js";
import { report } from "./report.js";
import { tx, type DatabaseSync } from "../db.js";
import { pruneLogs } from "./query.js";
import { safeStringify } from "./redact.js";
import type { LogRecord, LogSink } from "./types.js";

// Throughput, not policy: how many rows go in one statement and how often the
// prune runs. An operator cannot usefully choose either, so they stay here while
// the retention window and the flush cadence come from `CONFIG.logs`.

const INSERT_SQL = `INSERT INTO logs
  (at_ms, level, module, method, file, line, message, context_json, error_json,
   run_id, media_type, subject_kind, subject_id)
  VALUES (epoch_ms(?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

type Insert = ReturnType<DatabaseSync["prepare"]>;

export interface DbRetentionOptions {
  retentionDays?: number;
  maxRows?: number;
  retentionIntervalMs?: number;
  chunkSize?: number;
}

export interface DbSinkOptions {
  batchSize?: number;
  flushIntervalMs?: number;
  now?: () => number;
  /** `false` disables pruning; the table then grows until an operator prunes it. */
  /**
   * Retention bounds, or a function returning them. The function form is what
   * lets `logs.retention_days` and `logs.max_rows` be settings: the root is
   * built before settings can be read, so a number captured then would be the
   * build default forever.
   */
  retention?: DbRetentionOptions | (() => { retentionDays: number; maxRows: number }) | false;
}

interface Retention {
  readonly bounds: () => { readonly retentionDays: number; readonly maxRows: number };
  readonly retentionIntervalMs: number;
  readonly chunkSize: number | undefined;
}

function jsonOf(value: object | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return safeStringify(value);
}

function warning(at: number, dropped: number): LogRecord {
  return {
    at: new Date(at).toISOString(),
    level: "warn",
    module: "logs",
    message: `dropped ${dropped} log record${dropped === 1 ? "" : "s"} after a failed flush`,
    source: { file: null, line: null, method: null },
    context: { dropped },
  };
}

function bind(insert: Insert, record: LogRecord): void {
  // A partial identity remains in context_json, not in the searchable pair.
  const { subjectKind, subjectId } = record;
  const hasSubject = subjectKind != null && subjectId != null;
  insert.run(
    record.at,
    record.level,
    record.module,
    record.source?.method ?? null,
    record.source?.file ?? null,
    record.source?.line ?? null,
    record.message,
    jsonOf(record.context),
    jsonOf(record.error),
    record.runId ?? null,
    record.mediaType ?? null,
    hasSubject ? subjectKind : null,
    hasSubject ? subjectId : null,
  );
}

/**
 * One `beforeExit` listener for every live sink. A listener per sink would
 * trip the process listener warning once an application creates ten loggers.
 */
const live = new Set<{ flush(): void }>();
let hookInstalled = false;

function installExitHook(): void {
  if (hookInstalled) return;
  hookInstalled = true;
  process.on("beforeExit", () => {
    for (const sink of live) {
      try {
        sink.flush();
      } catch {
        // Exiting anyway; a sink that throws here already reported to stderr.
      }
    }
  });
}

export function createDbSink(options: DbSinkOptions = {}): LogSink {
  const batchSize = integerOption(options.batchSize, CONFIG.logs.batchSize.default, 1);
  const flushIntervalMs = integerOption(options.flushIntervalMs, CONFIG.logs.flushIntervalMs.default, 0);
  const now = options.now ?? Date.now;

  const retentionOption = options.retention;
  const retention: Retention | null =
    retentionOption === false
      ? null
      : {
          // A function is the live form; a plain object stays for callers that
          // own the number (tests, a throwaway logger).
          bounds:
            typeof retentionOption === "function"
              ? retentionOption
              : () => ({
                  retentionDays: retentionOption?.retentionDays ?? CONFIG.logs.retentionDays.default,
                  maxRows: retentionOption?.maxRows ?? CONFIG.logs.maxRows.default,
                }),
          retentionIntervalMs:
            (typeof retentionOption === "object" && retentionOption !== null
              ? retentionOption.retentionIntervalMs
              : undefined) ?? CONFIG.logs.retentionIntervalMs.default,
          chunkSize:
            typeof retentionOption === "object" && retentionOption !== null
              ? retentionOption.chunkSize
              : undefined,
        };

  let buffer: LogRecord[] = [];
  let dropped = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let closed = false;
  let lastRetentionAt: number | null = null;

  const stopTimer = (): void => {
    if (timer === null) return;
    clearInterval(timer);
    timer = null;
  };

  const retain = (): void => {
    if (retention === null) return;
    const at = now();
    if (lastRetentionAt !== null && at - lastRetentionAt < retention.retentionIntervalMs) return;
    lastRetentionAt = at;
    const bounds = retention.bounds();
    pruneLogs({
      retentionDays: bounds.retentionDays,
      maxRows: bounds.maxRows,
      now,
      chunkSize: retention.chunkSize,
    });
  };

  const flushSync = (): void => {
    if (buffer.length === 0 && dropped === 0) return;

    const batch = buffer;
    buffer = [];
    const lost = dropped;
    const records = lost === 0 ? batch : [warning(now(), lost), ...batch];

    try {
      tx((database) => {
        const insert = database.prepare(INSERT_SQL);
        for (const record of records) bind(insert, record);
      });
    } catch (failure) {
      dropped = lost + batch.length;
      report(`db sink flush failed: ${describeError(failure)}; dropped ${batch.length} record(s)`);
      return;
    }

    dropped = 0;
    try {
      retain();
    } catch (failure) {
      report(`log retention failed: ${describeError(failure)}`);
    }
  };

  const armTimer = (): void => {
    if (closed || flushIntervalMs <= 0 || timer !== null) return;
    timer = setInterval(flushSync, flushIntervalMs);
    // A logging timer must never be the reason the process stays alive.
    timer.unref();
  };

  const handle = { flush: flushSync };
  live.add(handle);
  installExitHook();

  return {
    write(records) {
      if (closed || records.length === 0) return;
      for (const record of records) {
        buffer.push(record);
        if (buffer.length >= batchSize) flushSync();
      }
      armTimer();
    },
    flush() {
      stopTimer();
      flushSync();
    },
    close() {
      closed = true;
      stopTimer();
      flushSync();
      live.delete(handle);
    },
  };
}
