/**
 * Vocabulary and record shapes for the diagnostic log.
 *
 * Nothing here participates in the audit trail: `decisions` and `events` stay
 * append-only product records, while a `LogRecord` is diagnostic output that
 * retention rotates away. A decision or an event must never be written through
 * this module, however convenient it looks at the call site.
 */

export const LOG_LEVELS = ["trace", "debug", "info", "warn", "error", "fatal"] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

/** Numeric weight so a level threshold is one integer compare, not an index lookup. */
export const LOG_LEVEL_RANK: Readonly<Record<LogLevel, number>> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
};

export function isLogLevel(value: unknown): value is LogLevel {
  return typeof value === "string" && (LOG_LEVELS as readonly string[]).includes(value);
}

export interface LogSource {
  file: string | null;
  line: number | null;
  method: string | null;
}

/**
 * A logged exception, flattened. The raw object is never kept because it can
 * hold cycles, getters and non-JSON values; these four fields are what a
 * stack trace reader actually needs.
 */
export interface LogErrorInfo {
  name: string;
  message: string;
  stack: string | null;
  code: string | null;
}

export interface LogRecord {
  at: string;
  level: LogLevel;
  module: string;
  message: string;
  source: LogSource;
  context?: Record<string, unknown> | null | undefined;
  error?: LogErrorInfo | null | undefined;
  runId?: string | null | undefined;
  mediaType?: "music" | "movie" | "tv" | null | undefined;
  subjectKind?: string | null | undefined;
  subjectId?: string | null | undefined;
}

/**
 * The seam between the logger and a destination.
 *
 * A worker process must never open the SQLite file, so it cannot use the DB
 * sink; it gets an HTTP sink implementing this interface instead and the
 * logger stays unchanged.
 */
export interface LogSink {
  write(records: readonly LogRecord[]): Promise<void> | void;
  flush?(): Promise<void> | void;
  close?(): Promise<void> | void;
}
