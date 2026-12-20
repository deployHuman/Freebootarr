/**
 * The diagnostic logger.
 *
 * Sinks may be asynchronous, so the logger never awaits one on the caller's
 * path: records go into one bounded queue per logger tree and are drained on a
 * timer, on `flushLogs()`, or on `closeLogs()`. `child()` shares that queue and
 * the sinks, which is what keeps a module's lines in order.
 *
 * Every public method is total. A hostile context (throwing getter, BigInt,
 * cycle), a rejecting sink or a full queue costs a log line, never a throw:
 * diagnostics must not be able to fail the request that produced them. For the
 * same reason the level filter runs before the call-site capture, which is the
 * expensive part of a suppressed line.
 *
 * A tree built by `createLogger` is registered so `flushLogs()` and
 * `closeLogs()` can reach it. `loggerFor` hands out children of one root, so a
 * healthy process holds exactly one registered tree for its lifetime; a caller
 * that builds a logger per unit of work (a job run, a request, a test) owns it
 * and must call `releaseLogger` when the unit ends. JavaScript cannot tell this
 * module that a logger became unreachable, so the registry is also bounded by a
 * constant — past it a new tree still logs on its own timer, but a global flush
 * no longer reaches it.
 */

import { createDbSink } from "./sink-db.js";
import { describeError } from "../errors.js";
import { report } from "./report.js";
import { captureSource } from "./source.js";
import { redact, scrubText } from "./redact.js";
import {
  LOG_LEVEL_RANK,
  isLogLevel,
  type LogErrorInfo,
  type LogLevel,
  type LogRecord,
  type LogSink,
} from "./types.js";
import { CONFIG } from "../config/index.js";
import { isMediaType } from "../domain.js";
import { isRecord } from "../json.js";
import { isNonEmptyString } from "../text/values.js";

// The level, the flush cadence and the queue depth are `CONFIG.logs.*` and
// `CONFIG.queue.*`; nothing here may re-type one of them.
const DEFAULT_LEVEL: LogLevel = CONFIG.logs.level.default;
const WARN_MODULE = "logs";

/**
 * Ceiling on registered trees. One process needs one (the `loggerFor` root);
 * the number is generous because reaching it means loggers are being created
 * per unit of work and never released. It is a constant, not a setting: an
 * overflowing registry is a programming error, not a deployment choice.
 */
export const MAX_REGISTRY_CORES = 1_000;

export interface Logger {
  readonly module: string;
  trace(message: string, context?: Record<string, unknown>): void;
  debug(message: string, context?: Record<string, unknown>): void;
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
  fatal(message: string, context?: Record<string, unknown>): void;
  /** Bound fields are merged into every following record. */
  child(module: string, fields?: Record<string, unknown>): Logger;
  /**
   * The exception variant, named rather than overloaded: `error("…")` logs a
   * message, `logError(err, "…")` logs the exception plus that message.
   */
  logError(error: unknown, message: string, context?: Record<string, unknown>): void;
}

export interface LoggerOptions {
  module: string;
  level?: LogLevel;
  sinks?: readonly LogSink[];
  now?: () => number;
  flushIntervalMs?: number;
  maxQueue?: number;
  fields?: Record<string, unknown>;
  rootDir?: string;
}

interface Core {
  threshold: number;
  sinks: readonly LogSink[];
  queue: LogRecord[];
  maxQueue: number;
  dropped: number;
  now: () => number;
  rootDir: string | undefined;
  flushIntervalMs: number;
  timer: ReturnType<typeof setInterval> | null;
  /** A flush is in progress; its sinks are the only thing this guards. */
  flushing: boolean;
  closed: boolean;
}

/**
 * Every tree `createLogger` built and no one has released, for
 * `flushLogs()`/`closeLogs()`. Membership is not what makes a logger work —
 * each core arms its own timer — so refusing past `MAX_REGISTRY_CORES` costs a
 * global flush, not the lines.
 */
const registry = new Set<Core>();

/** Which core a logger handle belongs to. Children share the tree's core. */
const cores = new WeakMap<Logger, Core>();

let registryFullReported = false;

function detach(core: Core): void {
  core.closed = true;
  registry.delete(core);
  if (registry.size < MAX_REGISTRY_CORES) registryFullReported = false;
  stopTimer(core);
}



function text(value: unknown, fallback: string): string {
  if (typeof value === "string") return value;
  try {
    return String(value);
  } catch {
    return fallback;
  }
}

function timestamp(now: () => number): string {
  try {
    const date = new Date(now());
    if (Number.isNaN(date.getTime())) throw new RangeError("clock returned an invalid time");
    return date.toISOString();
  } catch {
    return new Date().toISOString();
  }
}

// Log metadata keeps its exact spelling: whitespace-only text is still present.
function optionalText(value: unknown): string | null {
  return isNonEmptyString(value) ? value : null;
}

function mediaTypeOf(value: unknown): LogRecord["mediaType"] {
  return isMediaType(value) ? value : null;
}

function mergeContext(
  parts: readonly (Record<string, unknown> | null)[],
): Record<string, unknown> | null {
  let merged: Record<string, unknown> | null = null;
  for (const part of parts) {
    if (part === null) continue;
    merged ??= {};
    Object.assign(merged, part);
  }
  return merged;
}

/**
 * Redact each field object before merging, never after: `Object.assign` reads
 * getters, and a throwing getter must be neutralised by the redactor rather
 * than abort the whole record.
 */
function redactFields(value: Record<string, unknown> | null): Record<string, unknown> | null {
  if (value === null) return null;
  const redacted = redact(value);
  return isRecord(redacted) ? redacted : null;
}

/** The same treatment for the flattened error metadata a record carries. */
export function redactError(error: LogErrorInfo | null): LogErrorInfo | null {
  if (error === null) return null;
  const redacted = redact(error);
  if (!isRecord(redacted)) {
    return { name: "Error", message: "(redaction failed)", stack: null, code: null };
  }
  const field = (key: string): string | null =>
    typeof redacted[key] === "string" ? redacted[key] : null;
  return {
    name: field("name") ?? "Error",
    message: field("message") ?? "",
    stack: field("stack"),
    code: field("code"),
  };
}

/**
 * Bound fields named like the indexed columns are lifted onto the record so
 * `queryLogs` can filter in SQL instead of scanning `context_json`.
 */
function lift(context: Record<string, unknown> | null): Pick<
  LogRecord,
  "runId" | "mediaType" | "subjectKind" | "subjectId"
> {
  return {
    runId: optionalText(context?.runId),
    mediaType: mediaTypeOf(context?.mediaType),
    subjectKind: optionalText(context?.subjectKind),
    subjectId: optionalText(context?.subjectId),
  };
}

/** Shared with the stderr fallback so both flatten an exception identically. */
export function toLogErrorInfo(error: unknown): LogErrorInfo {
  const read = (object: object, key: string): unknown => {
    try {
      return (object as Record<string, unknown>)[key];
    } catch {
      return undefined;
    }
  };
  const codeOf = (object: object): string | null => {
    const code = read(object, "code");
    if (typeof code === "string") return code;
    if (typeof code === "number" || typeof code === "bigint") return String(code);
    return null;
  };
  const stackOf = (object: object): string | null => {
    const stack = read(object, "stack");
    return typeof stack === "string" ? stack : null;
  };

  if (error instanceof Error) {
    const name = optionalText(read(error, "name")) ?? "Error";
    return {
      name,
      message: text(read(error, "message"), ""),
      stack: stackOf(error),
      code: codeOf(error),
    };
  }

  if (typeof error === "object" && error !== null) {
    const name = optionalText(read(error, "name"));
    const message = optionalText(read(error, "message"));
    if (name !== null || message !== null) {
      return {
        name: name ?? "Error",
        message: message ?? "",
        stack: stackOf(error),
        code: codeOf(error),
      };
    }
  }

  return { name: "NonError", message: text(error, "(unprintable)"), stack: null, code: null };
}

function stopTimer(core: Core): void {
  if (core.timer === null) return;
  clearInterval(core.timer);
  core.timer = null;
}

function armTimer(core: Core): void {
  if (core.closed || core.flushIntervalMs <= 0 || core.timer !== null) return;
  core.timer = setInterval(() => {
    void flushCore(core);
  }, core.flushIntervalMs);
  // A logging timer must never be the reason the process stays alive.
  core.timer.unref();
}

function dropWarning(core: Core, dropped: number): LogRecord {
  return {
    at: timestamp(core.now),
    level: "warn",
    module: WARN_MODULE,
    message: `dropped ${dropped} log record${dropped === 1 ? "" : "s"} because the queue was full`,
    source: { file: null, line: null, method: null },
    context: { dropped },
  };
}

function emit(
  core: Core,
  module: string,
  bound: readonly (Record<string, unknown> | null)[],
  level: LogLevel,
  message: unknown,
  context: Record<string, unknown> | null,
  error: LogErrorInfo | null,
): void {
  try {
    if (core.closed) return;
    if (LOG_LEVEL_RANK[level] < core.threshold) return;

    // No `flushing` guard here: a log line emitted while a sink is draining
    // belongs in the queue for the next flush. The old guard returned before
    // the push *and* before the drop counter, so a slow (now streamed) rotation
    // silently lost every line emitted during it.
    const merged = mergeContext([...bound, context].map((part) => redactFields(part)));
    const record: LogRecord = {
      at: timestamp(core.now),
      level,
      module,
      message: scrubText(text(message, "(unprintable message)")),
      source: captureSource(core.rootDir),
      context: merged,
      // An error's message and stack are as capable of carrying a credential
      // as any context field — `fetch https://host?apikey=... failed` is the
      // ordinary shape — so they go through the same redactor before a sink
      // sees them.
      error: redactError(error),
      ...lift(merged),
    };

    core.queue.push(record);
    if (core.queue.length > core.maxQueue) {
      core.queue.shift();
      core.dropped += 1;
    }
    armTimer(core);
  } catch (failure) {
    report(`failed to record a ${level} line from ${module}: ${describeError(failure)}`);
  }
}

async function flushCore(core: Core): Promise<void> {
  stopTimer(core);
  // A sink that logs while it is being written to must not re-enter the flush.
  if (core.flushing) return;

  core.flushing = true;
  try {
    const batch = core.queue.splice(0, core.queue.length);
    if (core.dropped > 0) {
      batch.unshift(dropWarning(core, core.dropped));
      core.dropped = 0;
    }

    for (const sink of core.sinks) {
      try {
        if (batch.length > 0) await sink.write(batch);
        if (sink.flush !== undefined) await sink.flush();
      } catch (failure) {
        report(`log sink failed: ${describeError(failure)}`);
      }
    }
  } finally {
    core.flushing = false;
    // A line that arrived while the sink was draining is still in the queue.
    // The timer that would normally flush it may have fired during the flush
    // and returned at the guard above, so re-arm when there is work left.
    if (core.queue.length > 0) armTimer(core);
  }
}

function makeLogger(
  core: Core,
  module: string,
  bound: readonly (Record<string, unknown> | null)[],
): Logger {
  const logAt = (level: LogLevel) => (message: string, context?: Record<string, unknown>) =>
    emit(core, module, bound, level, message, isRecord(context) ? context : null, null);

  const created: Logger = {
    module,
    trace: logAt("trace"),
    debug: logAt("debug"),
    info: logAt("info"),
    warn: logAt("warn"),
    error: logAt("error"),
    fatal: logAt("fatal"),
    child(childModule, fields) {
      const next = typeof childModule === "string" && childModule.length > 0 ? childModule : module;
      const extra = isRecord(fields) ? fields : null;
      return makeLogger(core, next, [...bound, extra]);
    },
    logError(error, message, context) {
      try {
        const info = toLogErrorInfo(error);
        const label = typeof message === "string" && message.trim().length > 0 ? message : info.message;
        emit(core, module, bound, "error", label, isRecord(context) ? context : null, info);
      } catch (failure) {
        report(`failed to serialise an exception from ${module}: ${describeError(failure)}`);
      }
    },
  };
  cores.set(created, core);
  return created;
}

/**
 * Change how often the queue is flushed, and let the next write reschedule.
 *
 * The timer is cleared rather than restarted here: a logger with nothing queued
 * should not hold a timer, and the next emit starts one with the new interval.
 */
export function setLoggerFlushInterval(logger: Logger, intervalMs: number): void {
  const core = cores.get(logger);
  if (core === undefined || !Number.isFinite(intervalMs)) return;
  core.flushIntervalMs = Math.max(Math.trunc(intervalMs), 0);
  if (core.timer !== null) {
    clearTimeout(core.timer);
    core.timer = null;
  }
}

/**
 * Change the threshold of a logger and everything it spawned.
 *
 * Children share their root's core, so one call retunes the whole process. This
 * is what makes `logs.level` a setting rather than a boot constant: the level
 * is otherwise fixed when the root is built, and a change in the dashboard
 * would have looked applied while every line stayed filtered.
 */
export function setLoggerLevel(logger: Logger, level: LogLevel): void {
  const core = cores.get(logger);
  if (core === undefined || !isLogLevel(level)) return;
  core.threshold = LOG_LEVEL_RANK[level];
}

export function createLogger(options: LoggerOptions): Logger {
  if (typeof options.module !== "string" || options.module.trim().length === 0) {
    throw new TypeError("module must be a non-empty string");
  }

  const level = options.level !== undefined && isLogLevel(options.level) ? options.level : DEFAULT_LEVEL;
  const flushIntervalMs =
    options.flushIntervalMs === undefined || !Number.isFinite(options.flushIntervalMs)
      ? CONFIG.logs.flushIntervalMs.default
      : Math.max(Math.trunc(options.flushIntervalMs), 0);
  const maxQueue =
    options.maxQueue === undefined || !Number.isFinite(options.maxQueue)
      ? CONFIG.queue.maxPending.default
      : Math.max(Math.trunc(options.maxQueue), 1);
  const sinks = options.sinks ?? [createDbSink({ flushIntervalMs })];

  const core: Core = {
    threshold: LOG_LEVEL_RANK[level],
    sinks: [...sinks],
    queue: [],
    maxQueue,
    dropped: 0,
    now: options.now ?? Date.now,
    rootDir: options.rootDir,
    flushIntervalMs,
    timer: null,
    flushing: false,
    closed: false,
  };

  if (registry.size >= MAX_REGISTRY_CORES) {
    if (!registryFullReported) {
      registryFullReported = true;
      report(
        `log registry is full at ${MAX_REGISTRY_CORES} trees; release loggers created per unit of work`,
      );
    }
  } else {
    registry.add(core);
  }
  return makeLogger(core, options.module, [isRecord(options.fields) ? options.fields : null]);
}

/**
 * Add a sink to an existing tree. The root logger builds its sinks up front, so
 * a destination that depends on a value read later (the stored
 * `logs.file_enabled`) is attached this way instead. Records already queued
 * reach the new sink on the next flush; nothing is replayed.
 *
 * Returns false for a logger that is not queue-backed (a noop or stderr logger)
 * or one that has been released.
 */
export function addSink(logger: Logger, sink: LogSink): boolean {
  const core = cores.get(logger);
  if (core === undefined || core.closed) return false;
  // Replacement, not push: a flush in progress iterates the array it started
  // with, so a sink added mid-flush cannot receive half a batch.
  core.sinks = [...core.sinks, sink];
  return true;
}

/** Tests only: how many trees the module still tracks. */
export function registrySize(): number {
  return registry.size;
}

/** Drain every logger tree and flush every sink. */
export async function flushLogs(): Promise<void> {
  for (const core of [...registry]) await flushCore(core);
}

/** Flush, then close every sink. Loggers created afterwards start a new tree. */
export async function closeLogs(): Promise<void> {
  const trees = [...registry];
  registry.clear();
  registryFullReported = false;

  for (const core of trees) {
    await flushCore(core);
    core.closed = true;
    stopTimer(core);
    for (const sink of core.sinks) {
      try {
        if (sink.close !== undefined) await sink.close();
      } catch (failure) {
        report(`log sink close failed: ${describeError(failure)}`);
      }
    }
  }
}

/**
 * Release one logger tree: remove it from the registry, write what is still
 * queued, then close its sinks. Later lines from the same tree are dropped, and
 * a second release is a no-op.
 *
 * Children share their tree, so any handle reaches the same core: release the
 * logger you kept, not one of its children, and never release a child of the
 * `loggerFor` root — that tree is the whole process, and `resetRootLogger` is
 * its lifecycle.
 *
 * Returns false for a logger that was never registered (a noop or stderr
 * logger) or was already released.
 */
export async function releaseLogger(logger: Logger): Promise<boolean> {
  const core = cores.get(logger);
  if (core === undefined || core.closed) return false;

  // Closed before the flush so a line written during it is dropped rather than
  // left in a queue no one will drain again.
  detach(core);
  await flushCore(core);
  for (const sink of core.sinks) {
    try {
      if (sink.close !== undefined) await sink.close();
    } catch (failure) {
      report(`log sink close failed: ${describeError(failure)}`);
    }
  }
  return true;
}

/**
 * Drop one tree without flushing it, closing its sinks in the background.
 * `releaseLogger` is the normal way out; this is the synchronous variant for
 * `resetRootLogger`, where a test wants the old tree gone before the next line
 * is written and its unflushed queue is deliberately discarded.
 *
 * Returns false when the logger is not queue-backed or already released.
 */
export function forgetLogger(logger: Logger): boolean {
  const core = cores.get(logger);
  if (core === undefined || core.closed) return false;

  detach(core);
  for (const sink of core.sinks) {
    try {
      const closed = sink.close?.();
      if (closed !== undefined) void Promise.resolve(closed).catch(() => undefined);
    } catch (failure) {
      report(`log sink close failed: ${describeError(failure)}`);
    }
  }
  return true;
}
