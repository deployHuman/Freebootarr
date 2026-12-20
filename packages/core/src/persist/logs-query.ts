/**
 * Read side and retention for the diagnostic log.
 *
 * The public shapes (`LogQuery`, `LogCounts`, `PruneLogsOptions`) stay in
 * `logs/query.ts`, which re-exports these functions; the SQL lives here so the
 * module a reader imports cannot reach the connection.
 *
 * Retention lives in this file, not in the DB sink, so a test can call
 * `pruneLogs` directly and a scheduled run and a manual run cannot drift apart.
 *
 * Deletion happens in bounded chunks, one statement per chunk: deleting a
 * million rows in one transaction would hold the writer for the whole sweep,
 * and the writer is shared with every request in the process.
 *
 * The list clamps read `CONFIG.list.maxLimit`/`defaultLimit`; they are not
 * restated here.
 *
 * Single-writer only, like every store here: this opens the process `db()`
 * connection and never a second one. A worker gets an HTTP port, not this file.
 */

import { CONFIG } from "../config/index.js";
import { db } from "../db.js";
import {
  LOG_LEVELS,
  LOG_LEVEL_RANK,
  isLogLevel,
  type LogErrorInfo,
  type LogLevel,
  type LogRecord,
} from "../logs/types.js";
import type { LogCounts, LogQuery, PruneLogsOptions } from "../logs/query.js";
import { isRecord } from "../json.js";
import { requireText } from "../validators.js";
import { MS_PER_DAY } from "../time.js";
import { sqlPlaceholders } from "./chunks.js";

// How many rows one delete statement takes. Throughput, not an operator bound;
// the retention window and the row cap come from `CONFIG.logs`.
const DEFAULT_CHUNK = 1000;

const COLUMNS =
  "id, at, level, module, method, file, line, message, context_json, error_json, " +
  "run_id, media_type, subject_kind, subject_id";

interface LogRow {
  id: number;
  at: string;
  level: string;
  module: string;
  method: string | null;
  file: string | null;
  line: number | null;
  message: string;
  context_json: string | null;
  error_json: string | null;
  run_id: string | null;
  media_type: string | null;
  subject_kind: string | null;
  subject_id: string | null;
}

const MEDIA_TYPES = ["music", "movie", "tv"] as const;

function time(value: unknown, field: string): string {
  const text = requireText(value, field);
  if (Number.isNaN(Date.parse(text))) throw new TypeError(`${field} is not a valid date: ${text}`);
  return text;
}

function level(value: unknown, field: string): LogLevel {
  if (!isLogLevel(value)) {
    throw new TypeError(`${field} must be one of ${LOG_LEVELS.join(", ")} (got ${String(value)})`);
  }
  return value;
}

function mediaType(value: unknown): LogRecord["mediaType"] {
  return typeof value === "string" && (MEDIA_TYPES as readonly string[]).includes(value)
    ? (value as "music" | "movie" | "tv")
    : null;
}

function parseObject(json: string | null): Record<string, unknown> | null {
  if (json === null) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseError(json: string | null): LogErrorInfo | null {
  const object = parseObject(json);
  if (object === null) return null;
  const text = (key: string, fallback: string): string =>
    typeof object[key] === "string" ? object[key] : fallback;
  return {
    name: text("name", "Error"),
    message: text("message", ""),
    stack: typeof object.stack === "string" ? object.stack : null,
    code: typeof object.code === "string" ? object.code : null,
  };
}

function toRecord(row: LogRow): LogRecord {
  if (!isLogLevel(row.level)) {
    throw new Error(`logs row ${row.id} has an unknown level: ${row.level}`);
  }
  return {
    at: row.at,
    level: row.level,
    module: row.module,
    message: row.message,
    source: {
      file: row.file,
      line: row.line === null ? null : Number(row.line),
      method: row.method,
    },
    context: parseObject(row.context_json),
    error: parseError(row.error_json),
    runId: row.run_id,
    mediaType: mediaType(row.media_type),
    subjectKind: row.subject_kind,
    subjectId: row.subject_id,
  };
}

/** Newest first, because a diagnostic reader starts at the failure. */
export function queryLogs(query: LogQuery = {}): LogRecord[] {
  const where: string[] = [];
  const params: (string | number)[] = [];

  if (query.level !== undefined) {
    where.push("level = ?");
    params.push(level(query.level, "level"));
  }
  if (query.minLevel !== undefined) {
    const floor = LOG_LEVEL_RANK[level(query.minLevel, "minLevel")];
    const allowed = LOG_LEVELS.filter((candidate) => LOG_LEVEL_RANK[candidate] >= floor);
    where.push(`level IN (${sqlPlaceholders(allowed.length)})`);
    params.push(...allowed);
  }
  if (query.module !== undefined) {
    where.push("module = ?");
    params.push(requireText(query.module, "module"));
  }
  if (query.runId !== undefined) {
    where.push("run_id = ?");
    params.push(requireText(query.runId, "runId"));
  }
  if (query.subjectId !== undefined) {
    where.push("subject_id = ?");
    params.push(requireText(query.subjectId, "subjectId"));
  }
  if (query.mediaType !== undefined) {
    if (!(MEDIA_TYPES as readonly string[]).includes(query.mediaType)) {
      throw new TypeError(`mediaType must be one of ${MEDIA_TYPES.join(", ")}`);
    }
    where.push("media_type = ?");
    params.push(query.mediaType);
  }
  if (query.since !== undefined) {
    where.push("at_ms >= epoch_ms(?)");
    params.push(time(query.since, "since"));
  }
  if (query.until !== undefined) {
    where.push("at_ms <= epoch_ms(?)");
    params.push(time(query.until, "until"));
  }

  let limit = CONFIG.list.defaultLimit.default;
  if (query.limit !== undefined) {
    if (typeof query.limit !== "number" || !Number.isFinite(query.limit)) {
      throw new TypeError("limit must be a finite number");
    }
    limit = Math.min(Math.max(Math.trunc(query.limit), 1), CONFIG.list.maxLimit.default);
  }

  let offset = 0;
  if (query.offset !== undefined) {
    if (typeof query.offset !== "number" || !Number.isFinite(query.offset)) {
      throw new TypeError("offset must be a finite number");
    }
    offset = Math.max(Math.trunc(query.offset), 0);
  }

  const sql =
    `SELECT ${COLUMNS} FROM logs` +
    (where.length > 0 ? ` WHERE ${where.join(" AND ")}` : "") +
    " ORDER BY id DESC LIMIT ? OFFSET ?";
  const rows = db().prepare(sql).all(...params, limit, offset) as unknown as LogRow[];
  return rows.map(toRecord);
}

export function logCounts(options: { since?: string | undefined } = {}): LogCounts {
  const byLevel: Record<string, number> = Object.fromEntries(
    LOG_LEVELS.map((candidate) => [candidate, 0]),
  );
  const byModule: Record<string, number> = {};

  const since = options.since === undefined ? null : time(options.since, "since");
  const filter = since === null ? "" : " WHERE at_ms >= epoch_ms(?)";
  const params: string[] = since === null ? [] : [since];

  const levelRows = db()
    .prepare(`SELECT level, COUNT(*) AS n FROM logs${filter} GROUP BY level`)
    .all(...params) as unknown as { level: string; n: number }[];
  for (const row of levelRows) byLevel[row.level] = Number(row.n);

  const moduleRows = db()
    .prepare(`SELECT module, COUNT(*) AS n FROM logs${filter} GROUP BY module`)
    .all(...params) as unknown as { module: string; n: number }[];
  for (const row of moduleRows) byModule[row.module] = Number(row.n);

  const totalRow = db()
    .prepare(`SELECT COUNT(*) AS n FROM logs${filter}`)
    .get(...params) as unknown as { n: number };

  return { byLevel, byModule, total: Number(totalRow.n) };
}

function countRows(): number {
  const row = db().prepare("SELECT COUNT(*) AS n FROM logs").get() as unknown as { n: number };
  return Number(row.n);
}

function chunkSize(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_CHUNK;
  return Math.min(Math.max(Math.trunc(value), 1), 10_000);
}

/**
 * Delete rows older than `retentionDays`, then the oldest rows while the table
 * still exceeds `maxRows`.
 *
 * A non-positive bound disables that half of the policy rather than deleting
 * everything: an accidental `0` must not wipe the log.
 */
export function pruneLogs(options: PruneLogsOptions = {}): { deleted: number } {
  const now = options.now ?? Date.now;
  const retentionDays = options.retentionDays ?? CONFIG.logs.retentionDays.default;
  const maxRows = options.maxRows ?? CONFIG.logs.maxRows.default;
  const chunk = chunkSize(options.chunkSize);
  let deleted = 0;

  if (Number.isFinite(retentionDays) && retentionDays > 0) {
    const cutoff = new Date(now() - retentionDays * MS_PER_DAY).toISOString();
    for (;;) {
      const result = db()
        .prepare(
          "DELETE FROM logs WHERE id IN " +
            "(SELECT id FROM logs WHERE at_ms < epoch_ms(?) ORDER BY id LIMIT ?)",
        )
        .run(cutoff, chunk);
      const removed = Number(result.changes);
      deleted += removed;
      if (removed < chunk) break;
    }
  }

  if (Number.isFinite(maxRows) && maxRows > 0) {
    let total = countRows();
    while (total > maxRows) {
      const excess = Math.min(chunk, total - maxRows);
      const result = db()
        .prepare("DELETE FROM logs WHERE id IN (SELECT id FROM logs ORDER BY id LIMIT ?)")
        .run(excess);
      const removed = Number(result.changes);
      deleted += removed;
      total -= removed;
      // A row cap that cannot make progress would loop forever; stop instead.
      if (removed === 0) break;
    }
  }

  return { deleted };
}
