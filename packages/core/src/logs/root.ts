/**
 * The one logger the process uses.
 *
 * A process gets exactly one root `createLogger`; every module asks for a
 * child, so all lines share one bounded queue, one sink set and one flush
 * timer. A root per module would interleave the same writer's lines and
 * multiply the timers, which is why this module exists instead of each caller
 * constructing its own logger.
 *
 * The level and every retention number come from `CONFIG.logs.*`. Stored
 * settings are deliberately not consulted: `settings.ts` logs through this
 * module, so reading settings here would make the two import each other and
 * leave the logger unusable exactly when a broken settings table needs a
 * diagnostic.
 *
 * Two escape hatches exist because "the database is what failed" is when a
 * diagnostic is worth most:
 * - `FREEBOOTARR_LOG_FILE` adds a JSONL sink before any setting can be read;
 * - `FREEBOOTARR_LOG_LEVEL` sets the threshold before any setting can be read.
 *
 * The stored `logs.file_*` settings are applied by the process entry point
 * through `enableFileSink()` after migrations, because this module cannot read
 * `settings.ts` without the cycle above. The file is a diagnostic copy: the
 * database remains the record, and the file exists for the case where the
 * database is what failed.
 */

import path from "node:path";
import { describeError } from "../errors.js";
import { report } from "./report.js";
import { BYTES_PER_MB, CONFIG } from "../config/index.js";
import { stateDir } from "../db.js";
import {
  addSink,
  createLogger,
  forgetLogger,
  redactError,
  setLoggerFlushInterval,
  setLoggerLevel,
  toLogErrorInfo,
  type Logger,
} from "./logger.js";
import { redact, safeStringify, scrubText } from "./redact.js";
import { createDbSink } from "./sink-db.js";
import { createFileSink } from "./sink-file.js";
import {
  LOG_LEVEL_RANK,
  isLogLevel,
  type LogErrorInfo,
  type LogLevel,
  type LogSink,
} from "./types.js";
import { isRecord } from "../json.js";

const ROOT_MODULE = "freebootarr";
const LOG_FILE_NAME = "logs.jsonl";
const NO_ERROR: LogErrorInfo = Object.freeze({
  name: "NonError",
  message: "(unprintable)",
  stack: null,
  code: null,
});



const noop = (): void => undefined;

/** A logger that discards everything, for a pure function or a test. */
export const NOOP_LOGGER: Logger = {
  module: "noop",
  trace: noop,
  debug: noop,
  info: noop,
  warn: noop,
  error: noop,
  fatal: noop,
  child: () => NOOP_LOGGER,
  logError: noop,
};

function rootLevel(): LogLevel {
  const raw = process.env.FREEBOOTARR_LOG_LEVEL?.trim().toLowerCase();
  return raw !== undefined && isLogLevel(raw) ? raw : CONFIG.logs.level.default;
}

function closeSink(sink: LogSink): void {
  try {
    const closed = sink.close?.();
    if (closed !== undefined) void Promise.resolve(closed).catch(() => undefined);
  } catch (failure) {
    report(`log sink close failed: ${describeError(failure)}`);
  }
}

/**
 * Writes JSON lines to stderr. Used before the schema exists, so it never
 * touches the database, the settings store or a sink.
 */
export function stderrLogger(module: string, level: LogLevel = rootLevel()): Logger {
  const name = module.trim().length > 0 ? module : ROOT_MODULE;
  const threshold = LOG_LEVEL_RANK[level];

  const emit = (
    recordLevel: LogLevel,
    message: string,
    context: Record<string, unknown> | undefined,
    error: LogErrorInfo | null,
    bound: readonly Record<string, unknown>[],
  ): void => {
    if (LOG_LEVEL_RANK[recordLevel] < threshold) return;
    try {
      const parts = [...bound, ...(isRecord(context) ? [context] : [])];
      const merged = Object.assign({}, ...parts) as Record<string, unknown>;
      const line = safeStringify({
        at: new Date().toISOString(),
        level: recordLevel,
        module: name,
        message: scrubText(typeof message === "string" ? message : String(message)),
        ...(Object.keys(merged).length === 0 ? {} : { context: redact(merged) }),
        // The last-resort sink reads the same credential rules as the queue
        // path: an error message is the ordinary place one turns up.
        ...(error === null ? {} : { error: redactError(error) }),
      });
      if (line !== null) process.stderr.write(`${line}\n`);
    } catch {
      // The last-resort sink must not throw into the caller that produced it.
    }
  };

  const make = (
    moduleName: string,
    bound: readonly Record<string, unknown>[],
  ): Logger => ({
    module: moduleName,
    trace: (message, context) => emit("trace", message, context, null, bound),
    debug: (message, context) => emit("debug", message, context, null, bound),
    info: (message, context) => emit("info", message, context, null, bound),
    warn: (message, context) => emit("warn", message, context, null, bound),
    error: (message, context) => emit("error", message, context, null, bound),
    fatal: (message, context) => emit("fatal", message, context, null, bound),
    child(childModule, fields) {
      const next =
        typeof childModule === "string" && childModule.trim().length > 0 ? childModule : moduleName;
      return make(next, isRecord(fields) ? [...bound, fields] : bound);
    },
    logError(error, message, context) {
      let info: LogErrorInfo;
      try {
        info = toLogErrorInfo(error);
      } catch {
        info = NO_ERROR;
      }
      emit("error", message, context, info, bound);
    },
  });

  return make(name, []);
}

let root: Logger | null = null;
let rootSinks: LogSink[] = [];

/**
 * The file sink, once one exists, so a second install is a no-op rather than a
 * second writer. `null` also means "off", which is what `enableFileSink`
 * reports as the reason when it declines.
 */
let fileSinkPath: string | null = null;

/**
 * A sink created by `enableFileSink` before any root existed. The root build
 * picks it up; the environment variable is then skipped, so a setting and an
 * env var can never install two files.
 */
let prebuiltFileSink: LogSink | null = null;

/** Where the JSONL copy lives: one derived location, never a setting. */
export function fileLogPath(): string {
  return path.join(stateDir(), LOG_FILE_NAME);
}

export interface EnableFileSinkOptions {
  /** Tests only: write somewhere other than `<stateDir>/logs.jsonl`. */
  filePath?: string;
  /** Rotation bound; a caller passes the resolved `logs.file_max_mb`. */
  maxBytes?: number;
  maxFiles?: number;
  /** Weekly rotation and archive retention; the caller passes the resolved settings. */
  rotateDays?: number;
  retentionDays?: number;
}

export interface EnableFileSinkResult {
  enabled: boolean;
  /** Why it is off, or `already enabled` when a sink was installed first. */
  reason?: string;
  filePath: string;
  /**
   * Set when a sink is already running with different bounds. Rotation lives
   * inside the sink's own state, so the caller is told the change waits for a
   * restart instead of the dashboard quietly showing a value that does nothing.
   */
  boundsChanged?: boolean;
}

/** The bounds a running sink was built with, for the restart-needed comparison. */
type RetentionBounds = { readonly retentionDays: number; readonly maxRows: number };

/**
 * The retention a running process should apply. Registered by the composition
 * that can read settings, so this module needs no import of the settings layer
 * (which imports the logger for its own breadcrumb) and the sink still asks for
 * the *current* numbers at each prune instead of the boot ones.
 */
let retentionProvider: (() => RetentionBounds) | null = null;

/** Called once by the process composition; `null` restores the build defaults. */
export function setRootRetention(provider: (() => RetentionBounds) | null): void {
  retentionProvider = provider;
}

function defaultRetention(): RetentionBounds {
  return {
    retentionDays: CONFIG.logs.retentionDays.default,
    maxRows: CONFIG.logs.maxRows.default,
  };
}

let fileSinkBounds: FileSinkBounds | null = null;

interface FileSinkBounds {
  maxBytes: number;
  maxFiles: number;
  rotateDays: number;
  retentionDays: number;
}

function buildSinks(): LogSink[] {
  const sinks: LogSink[] = [];

  try {
    sinks.push(
      createDbSink({
        flushIntervalMs: CONFIG.logs.flushIntervalMs.default,
        // The bounds are read at prune time, so `logs.retention_days` and
        // `logs.max_rows` are settings rather than numbers frozen at boot.
        retention: () => (retentionProvider ?? defaultRetention)(),
      }),
    );
  } catch (failure) {
    report(`database sink unavailable: ${describeError(failure)}`);
  }

  if (prebuiltFileSink !== null) {
    sinks.push(prebuiltFileSink);
    prebuiltFileSink = null;
    return sinks;
  }

  // The environment variable is the only path readable before settings exist;
  // the stored `logs.file_enabled` is applied later through `enableFileSink`.
  const filePath = process.env.FREEBOOTARR_LOG_FILE?.trim() ?? "";
  if (filePath.length > 0 && fileSinkPath === null) {
    try {
      sinks.push(
        createFileSink({
          filePath,
          maxBytes: CONFIG.logs.fileMaxMb.default * BYTES_PER_MB,
          maxFiles: CONFIG.logs.fileMaxFiles.default,
          rotateDays: CONFIG.logs.fileRotateDays.default,
          retentionDays: CONFIG.logs.fileRetentionDays.default,
        }),
      );
      fileSinkPath = path.resolve(filePath);
    } catch (failure) {
      report(`file sink unavailable: ${describeError(failure)}`);
    }
  }

  return sinks;
}

function buildRoot(): Logger | null {
  const sinks = buildSinks();
  if (sinks.length === 0) return null;

  try {
    const created = createLogger({
      module: ROOT_MODULE,
      level: rootLevel(),
      flushIntervalMs: CONFIG.logs.flushIntervalMs.default,
      maxQueue: CONFIG.queue.maxPending.default,
      sinks,
    });
    rootSinks = sinks;
    return created;
  } catch (failure) {
    for (const sink of sinks) closeSink(sink);
    throw failure;
  }
}

/**
 * Retune the live process from a resolved setting.
 *
 * `FREEBOOTARR_LOG_LEVEL` still wins when it is set: it exists so a boot that
 * fails before the database can be read still logs. Otherwise the operator's
 * `logs.level` is applied here, at boot and again whenever it is written, so the
 * dashboard control is the one that decides.
 */
export function setRootLogLevel(level: LogLevel): void {
  if (process.env.FREEBOOTARR_LOG_LEVEL?.trim()) return;
  const live = root ?? (root = buildRoot());
  if (live !== null) setLoggerLevel(live, level);
}

/** The flush cadence is a setting too; the same live-root rule applies. */
export function setRootFlushInterval(intervalMs: number): void {
  const live = root;
  if (live !== null) setLoggerFlushInterval(live, intervalMs);
}

/** The process-wide root: one db sink, children per module, no second timer. */
export function loggerFor(module: string): Logger {
  const name = typeof module === "string" && module.trim().length > 0 ? module : ROOT_MODULE;

  try {
    root ??= buildRoot();
    if (root !== null) return root.child(name);
  } catch (failure) {
    report(`root logger failed to start: ${describeError(failure)}`);
    root = null;
  }

  // A logger that cannot start must still leave a trail, and must not throw.
  return stderrLogger(name);
}

/**
 * Add the JSONL file sink to the live root, or arrange for the next root to
 * include it. Called by the process entry point after migrations, where the
 * stored `logs.file_enabled` can be read.
 *
 * Idempotent: the first install wins, and a second call reports
 * `already enabled` rather than adding a second writer — including when the
 * environment variable installed the sink first. Safe before any line is
 * written (the root picks the sink up when it is built) and after (the sink
 * joins the existing queue and receives everything from the next flush on).
 */
export function enableFileSink(options: EnableFileSinkOptions = {}): EnableFileSinkResult {
  // The same bounds the environment path uses, so an option left out never
  // falls through to a number restated in the sink.
  const bounds: FileSinkBounds = {
    maxBytes: options.maxBytes ?? CONFIG.logs.fileMaxMb.default * BYTES_PER_MB,
    maxFiles: options.maxFiles ?? CONFIG.logs.fileMaxFiles.default,
    rotateDays: options.rotateDays ?? CONFIG.logs.fileRotateDays.default,
    retentionDays: options.retentionDays ?? CONFIG.logs.fileRetentionDays.default,
  };

  if (fileSinkPath !== null) {
    const changed =
      fileSinkBounds !== null &&
      (fileSinkBounds.maxBytes !== bounds.maxBytes ||
        fileSinkBounds.maxFiles !== bounds.maxFiles ||
        fileSinkBounds.rotateDays !== bounds.rotateDays ||
        fileSinkBounds.retentionDays !== bounds.retentionDays);
    return {
      enabled: true,
      reason: "already enabled",
      filePath: fileSinkPath,
      boundsChanged: changed,
    };
  }

  const filePath = path.resolve(options.filePath ?? fileLogPath());
  let sink: LogSink;
  try {
    sink = createFileSink({ filePath, ...bounds });
  } catch (failure) {
    const reason = describeError(failure);
    report(`file sink unavailable: ${reason}`);
    return { enabled: false, reason, filePath };
  }

  if (root !== null) {
    if (!addSink(root, sink)) {
      closeSink(sink);
      return { enabled: false, reason: "the root logger is not queue-backed", filePath };
    }
  } else {
    prebuiltFileSink = sink;
  }

  fileSinkPath = filePath;
  fileSinkBounds = bounds;
  return { enabled: true, filePath };
}

/** Whether a JSONL sink is writing in this process right now. */
export function fileSinkActive(): boolean {
  return fileSinkPath !== null;
}

/** Tests only: forget the root so the next `loggerFor` builds a new one. */
export function resetRootLogger(): void {
  const previous = root;
  const sinks = rootSinks;
  root = null;
  rootSinks = [];
  fileSinkPath = null;
  fileSinkBounds = null;
  if (prebuiltFileSink !== null) {
    closeSink(prebuiltFileSink);
    prebuiltFileSink = null;
  }

  // Dropping the core also removes it from the logger registry, so a test that
  // resets between cases does not leave a closed tree behind for every reset.
  if (previous !== null && forgetLogger(previous)) return;
  for (const sink of sinks) closeSink(sink);
}
