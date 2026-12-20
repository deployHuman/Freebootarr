/**
 * Durable notification state: the `notification_cursor` row and the ascending
 * read of `events` the dispatcher needs.
 *
 * The cursor is one row (the migration guarantees `singleton = 1`), seeded at 0.
 * `advance` is a single guarded UPDATE: `WHERE last_event_id < ?`, plus a
 * trigger in the schema, so two callers can never move it backwards and a
 * duplicate advance is a no-op including its counters. It is deliberately not a
 * transaction around read-then-write; the guard makes the write itself the
 * compare-and-set.
 *
 * `listAfter` is a projection, not a second event decoder: it selects only the
 * columns the envelope carries. `listEvents` in `events/stream.ts` is newest-first with
 * one type filter, which is the right shape for the UI and the wrong shape for a
 * dispatcher that must walk forward over a set of subscribed types. The payload
 * round-trip is the same JSON the stream stores; a row whose payload is not an
 * object is a corrupt row and throws rather than being delivered as `{}`.
 *
 * Reads treat a missing database file or a missing table as the zero cursor:
 * before the first migration nothing can have been delivered, and a status route
 * must not create a database just to answer. A *write* to a missing table throws,
 * because silently losing the cursor would re-deliver the whole stream.
 *
 * Single-writer only, like every store here: this opens the process `db()`
 * connection and never a second one.
 */

import fs from "node:fs";

import { db, dbPath, type DatabaseSync } from "../db.js";
import { stderrLogger } from "../logs/root.js";
import type {
  NotificationAdvance,
  NotificationCursorState,
  NotificationEvent,
  NotificationStore,
} from "../notifications/dispatch.js";
import { tryParseJsonObject } from "../json.js";
import { messageOf } from "../errors.js";
import { sqlPlaceholders } from "./chunks.js";

const log = stderrLogger("notifications");

const SELECT_CURSOR = `
  SELECT singleton, last_event_id, updated_at, delivered_count, failed_count,
         last_failure_event_id, last_failure_at, last_failure_reason
  FROM notification_cursor
  WHERE singleton = 1
`;

/**
 * One forward step. The CASE arms keep the previous failure when this advance
 * carries none; the guard makes a replayed advance a no-op, counters included.
 */
const ADVANCE_CURSOR = `
  UPDATE notification_cursor SET
    last_event_id = ?,
    updated_at_ms = epoch_ms(?),
    delivered_count = delivered_count + ?,
    failed_count = failed_count + ?,
    last_failure_event_id =
      CASE WHEN ? IS NULL THEN last_failure_event_id ELSE ? END,
    last_failure_at_ms =
      CASE WHEN ? IS NULL THEN last_failure_at_ms ELSE ? END,
    last_failure_reason =
      CASE WHEN ? IS NULL THEN last_failure_reason ELSE ? END
  WHERE singleton = 1 AND last_event_id < ?
`;

const INSERT_CURSOR = "INSERT OR IGNORE INTO notification_cursor (singleton) VALUES (1)";
const DELETE_CURSOR = "DELETE FROM notification_cursor";

interface CursorRow {
  singleton: number;
  last_event_id: number;
  updated_at: number;
  delivered_count: number;
  failed_count: number;
  last_failure_event_id: number | null;
  last_failure_at: number | null;
  last_failure_reason: string | null;
}

interface EventRow {
  id: number;
  at: string;
  type: string;
  actor: string;
  payload_json: string;
}

export const EMPTY_CURSOR: NotificationCursorState = Object.freeze({
  lastEventId: 0,
  updatedAt: null,
  delivered: 0,
  failed: 0,
  lastFailure: null,
});

function isMissingTable(error: unknown): boolean {
  return error instanceof Error && /no such table: notification_cursor/i.test(error.message);
}

/**
 * The zero cursor for a process that has never opened a database. Once the file
 * exists this is the shared `db()` connection, the same one every store uses.
 */
function connection(): DatabaseSync | null {
  if (!fs.existsSync(dbPath())) return null;
  try {
    return db();
  } catch (error) {
    log.warn("notification database is unavailable", { error: messageOf(error) });
    return null;
  }
}

function typesClause(types: readonly string[]): { sql: string; params: string[] } {
  const placeholders = sqlPlaceholders(types.length);
  return { sql: `type IN (${placeholders})`, params: [...types] };
}

function toCursor(row: CursorRow | undefined): NotificationCursorState {
  if (row === undefined) return EMPTY_CURSOR;
  if (!Number.isInteger(row.last_event_id) || row.last_event_id < 0) {
    throw new TypeError("notification_cursor.last_event_id must be a non-negative integer");
  }
  const failure =
    row.last_failure_event_id !== null &&
    row.last_failure_at !== null &&
    row.last_failure_reason !== null
      ? {
          eventId: row.last_failure_event_id,
          at: row.last_failure_at,
          reason: row.last_failure_reason,
        }
      : null;
  return {
    lastEventId: row.last_event_id,
    updatedAt: row.updated_at === 0 ? null : row.updated_at,
    delivered: row.delivered_count,
    failed: row.failed_count,
    lastFailure: failure,
  };
}

export class SqlNotificationStore implements NotificationStore {
  read(): NotificationCursorState {
    const database = connection();
    if (database === null) return EMPTY_CURSOR;
    let row: CursorRow | undefined;
    try {
      row = database.prepare(SELECT_CURSOR).get() as CursorRow | undefined;
    } catch (error) {
      // A table that does not exist yet is "nothing delivered"; anything else is
      // real damage and must not be reported as a fresh cursor.
      if (isMissingTable(error)) return EMPTY_CURSOR;
      throw error;
    }
    return toCursor(row);
  }

  listAfter(afterId: number, types: readonly string[], limit: number): NotificationEvent[] {
    if (types.length === 0) return [];
    // SQLite reads a negative LIMIT as "no limit", which would turn a bad caller
    // into an unbounded read; the page size is the caller's bound, not a suggestion.
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError("limit must be a positive integer");
    }
    const database = connection();
    if (database === null) return [];

    const { sql, params } = typesClause(types);
    const rows = database
      .prepare(
        `SELECT id, at, type, actor, payload_json FROM events
         WHERE id > ? AND ${sql}
         ORDER BY id ASC LIMIT ?`,
      )
      .all(afterId, ...params, limit) as unknown as EventRow[];

    return rows.map((row) => {
      const parsed = tryParseJsonObject(row.payload_json);
      if (!parsed.ok) {
        throw new TypeError(`events row ${row.id} has invalid payload_json`);
      }
      return {
        id: Number(row.id),
        at: row.at,
        type: row.type,
        actor: row.actor,
        payload: parsed.value,
      };
    });
  }

  countAfter(afterId: number, types: readonly string[]): number {
    if (types.length === 0) return 0;
    const database = connection();
    if (database === null) return 0;

    const { sql, params } = typesClause(types);
    const row = database
      .prepare(`SELECT COUNT(*) AS count FROM events WHERE id > ? AND ${sql}`)
      .get(afterId, ...params) as { count: number } | undefined;
    return row?.count ?? 0;
  }

  /**
   * Moves the cursor forward. The guard and the schema trigger both refuse a
   * rewind, so a retry of an already-advanced step only wastes a statement.
   */
  advance(update: NotificationAdvance): void {
    const database = connection();
    if (database === null) {
      throw new Error("notification cursor cannot advance without a state directory");
    }
    if (!Number.isInteger(update.lastEventId) || update.lastEventId < 0) {
      throw new RangeError("lastEventId must be a non-negative integer");
    }
    for (const [field, value] of [
      ["delivered", update.delivered],
      ["failed", update.failed],
    ] as const) {
      if (!Number.isInteger(value) || value < 0) {
        throw new RangeError(`${field} must be a non-negative integer`);
      }
    }
    const failure = update.failure ?? null;
    if (
      failure !== null &&
      (!Number.isInteger(failure.eventId) ||
        failure.eventId < 1 ||
        !Number.isInteger(failure.at) ||
        failure.at < 0 ||
        failure.reason.length === 0)
    ) {
      throw new TypeError("a recorded failure needs an event id, a time and a reason");
    }

    database.prepare(INSERT_CURSOR).run();
    database
      .prepare(ADVANCE_CURSOR)
      .run(
        update.lastEventId,
        update.at,
        update.delivered,
        update.failed,
        failure === null ? null : failure.eventId,
        failure === null ? null : failure.eventId,
        failure === null ? null : failure.at,
        failure === null ? null : failure.at,
        failure === null ? null : failure.reason,
        failure === null ? null : failure.reason,
        update.lastEventId,
      );
  }

  /** Test isolation only: a real process never resets delivery progress. */
  clear(): void {
    const database = connection();
    if (database === null) return;
    database.prepare(DELETE_CURSOR).run();
    database.prepare(INSERT_CURSOR).run();
  }
}
