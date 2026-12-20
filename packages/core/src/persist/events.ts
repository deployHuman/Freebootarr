/**
 * The append-only event stream: the two statements that read and append `events`.
 *
 * The public shapes (`NewEvent`, `EventRecord`, `EventFilter`) stay in
 * `events.ts`, which re-exports these functions; the SQL lives here so the
 * module a plugin imports cannot reach the connection. Append-only is enforced
 * by SQLite triggers, not convention: an UPDATE or DELETE on `events` aborts.
 *
 * Validation runs before the transaction opens, so an invalid event never
 * touches the table. Every append is one `tx`, which means an event written
 * inside a caller's transaction joins it and rolls back with it.
 *
 * Single-writer only, like every store here: this opens the process `db()`
 * connection and never a second one. A worker gets an HTTP port, not this file.
 */

import { db, tx, type DatabaseSync } from "../db.js";
import { isGate, isMediaType, isOutcome } from "../domain.js";
import {
  EVENT_CLASS_AREAS,
  EVENT_CLASS_IDS,
  SYSTEM_EVENT_CLASS,
  eventClassOfType,
  isEventClassId,
  type EventClassId,
} from "../events/classes.js";
import { EVENT_PRUNED_TYPE, EVENT_PRUNE_SCOPE } from "../events/prune.js";
import type {
  EventClassCount,
  EventFilter,
  EventPruneResponse,
  EventPruneScope,
  EventRecord,
  EventRetentionStats,
  NewEvent,
} from "../events/stream.js";
import { CONFIG } from "../config/index.js";
import { isRecord, tryParseJsonObject } from "../json.js";
import { requireText } from "../validators.js";
import { MS_PER_DAY } from "../time.js";

interface EventRow {
  id: number;
  at: string;
  type: string;
  actor: string;
  media_type: string | null;
  subject_kind: string | null;
  subject_id: string | null;
  run_id: string | null;
  payload_json: string;
}

function optional(value: unknown, field: string): string | null {
  if (value == null) return null;
  return requireText(value, field);
}

function classCondition(eventClass: EventClassId, params: (string | number)[]): string {
  if (eventClass === SYSTEM_EVENT_CLASS) {
    const prefixes = Object.values(EVENT_CLASS_AREAS).flat().map((area) => `${area}.%`);
    params.push(...prefixes);
    return `NOT (${prefixes.map(() => "type LIKE ?").join(" OR ")})`;
  }
  const prefixes = EVENT_CLASS_AREAS[eventClass].map((area) => `${area}.%`);
  params.push(...prefixes);
  return `(${prefixes.map(() => "type LIKE ?").join(" OR ")})`;
}

function totalEvents(database: DatabaseSync): number {
  const row = database.prepare("SELECT COUNT(*) AS count FROM events").get() as { count: number };
  return Number(row.count);
}

function classCounts(
  database: DatabaseSync,
  where: readonly string[],
  params: readonly (string | number)[],
): EventClassCount[] {
  const rows = database
    .prepare(
      "SELECT type, COUNT(*) AS count FROM events" +
        (where.length === 0 ? "" : ` WHERE ${where.join(" AND ")}`) +
        " GROUP BY type",
    )
    .all(...params) as unknown as { type: string; count: number }[];
  const totals = new Map<EventClassId, number>();
  for (const row of rows) {
    const eventClass = eventClassOfType(row.type);
    totals.set(eventClass, (totals.get(eventClass) ?? 0) + Number(row.count));
  }
  return EVENT_CLASS_IDS.flatMap((eventClass) => {
    const count = totals.get(eventClass) ?? 0;
    return count > 0 ? [{ eventClass, count }] : [];
  });
}

function toRecord(row: EventRow): EventRecord {
  if (row.media_type !== null && !isMediaType(row.media_type)) {
    throw new Error(`events row ${row.id} has an unknown media_type: ${row.media_type}`);
  }
  // One corrupt audit row must not break the whole event listing; the row
  // still answers with its identity and an empty payload.
  const payload = tryParseJsonObject(row.payload_json);
  return {
    id: Number(row.id),
    at: row.at,
    type: row.type,
    actor: row.actor,
    mediaType: row.media_type,
    subjectKind: row.subject_kind,
    subjectId: row.subject_id,
    runId: row.run_id,
    payload: payload.ok ? payload.value : {},
  };
}

export function appendEvent(event: NewEvent): EventRecord {
  const type = requireText(event.type, "type");
  const actor = requireText(event.actor, "actor");
  const at = event.at ?? new Date().toISOString();
  if (event.mediaType != null && !isMediaType(event.mediaType)) {
    throw new TypeError(`mediaType must be one of music, movie, tv (got ${String(event.mediaType)})`);
  }
  const payload = event.payload ?? {};
  if (!isRecord(payload)) {
    throw new TypeError("payload must be a plain object");
  }

  const mediaType = event.mediaType ?? null;
  const subjectKind = optional(event.subjectKind, "subjectKind");
  const subjectId = optional(event.subjectId, "subjectId");
  if ((subjectKind === null) !== (subjectId === null)) {
    throw new TypeError("subjectKind and subjectId must be supplied together");
  }
  const runId = optional(event.runId, "runId");
  const payloadJson = JSON.stringify(payload);

  return tx((database) => {
    const result = database
      .prepare(
        `INSERT INTO events
           (at_ms, type, actor, media_type, subject_kind, subject_id, run_id, payload_json)
         VALUES (epoch_ms(?), ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(at, type, actor, mediaType, subjectKind, subjectId, runId, payloadJson);
    return {
      id: Number(result.lastInsertRowid),
      at,
      type,
      actor,
      mediaType,
      subjectKind,
      subjectId,
      runId,
      payload,
    };
  });
}

export function listEvents(filter: EventFilter = {}): EventRecord[] {
  const where: string[] = [];
  const params: (string | number)[] = [];

  if (filter.afterId !== undefined) {
    where.push("id > ?");
    params.push(filter.afterId);
  }
  if (filter.type !== undefined) {
    where.push("type = ?");
    params.push(filter.type);
  }
  if (filter.eventClass !== undefined) {
    if (!isEventClassId(filter.eventClass)) {
      throw new TypeError(`eventClass is not a known class (got ${String(filter.eventClass)})`);
    }
    where.push(classCondition(filter.eventClass, params));
  }
  if (filter.mediaType !== undefined) {
    if (!isMediaType(filter.mediaType)) {
      throw new TypeError(`mediaType must be one of music, movie, tv (got ${String(filter.mediaType)})`);
    }
    where.push("media_type = ?");
    params.push(filter.mediaType);
  }
  if (filter.subjectId !== undefined) {
    where.push("subject_id = ?");
    params.push(filter.subjectId);
  }
  if (filter.runId !== undefined) {
    where.push("run_id = ?");
    params.push(filter.runId);
  }
  if (filter.outcome !== undefined) {
    if (!isOutcome(filter.outcome)) {
      throw new TypeError(`outcome is not a known outcome (got ${String(filter.outcome)})`);
    }
    where.push("json_extract(payload_json, '$.outcome') = ?");
    params.push(filter.outcome);
  }
  if (filter.gate !== undefined) {
    if (!isGate(filter.gate)) {
      throw new TypeError(`gate is not a known gate (got ${String(filter.gate)})`);
    }
    where.push("json_extract(payload_json, '$.gate') = ?");
    params.push(filter.gate);
  }
  if (filter.reasonCode !== undefined) {
    if (!isGate(filter.reasonCode)) {
      throw new TypeError(`reasonCode is not a known gate (got ${String(filter.reasonCode)})`);
    }
    where.push(
      "EXISTS (SELECT 1 FROM json_each(events.payload_json, '$.reasons') " +
        "WHERE json_extract(value, '$.code') = ?)",
    );
    params.push(filter.reasonCode);
  }
  if (filter.releaseIdentity !== undefined) {
    where.push("json_extract(payload_json, '$.release.identity') = ?");
    params.push(requireText(filter.releaseIdentity, "releaseIdentity"));
  }

  const limit = Math.min(
    Math.max(Math.trunc(filter.limit ?? CONFIG.list.defaultLimit.default), 1),
    CONFIG.list.maxLimit.default,
  );
  const sql =
    "SELECT id, at, type, actor, media_type, subject_kind, subject_id, run_id, payload_json " +
    "FROM events" +
    (where.length > 0 ? ` WHERE ${where.join(" AND ")}` : "") +
    " ORDER BY id DESC LIMIT ?";
  const rows = db().prepare(sql).all(...params, limit) as unknown as EventRow[];
  return rows.map(toRecord);
}

export interface EventRetentionOptions {
  readonly retentionDays: number;
  readonly now?: number | undefined;
}

export function eventRetentionStats(options: EventRetentionOptions): EventRetentionStats {
  const database = db();
  const retentionDays = options.retentionDays;
  const nowMs = options.now ?? Date.now();
  const summary = database
    .prepare(`SELECT (SELECT COUNT(*) FROM events) AS total,
      (SELECT at FROM events ORDER BY at_ms LIMIT 1) AS oldestAt,
      (SELECT at FROM events ORDER BY at_ms DESC LIMIT 1) AS newestAt`)
    .get() as { total: number; oldestAt: string | null; newestAt: string | null };
  const cutoff =
    retentionDays > 0 ? new Date(nowMs - retentionDays * MS_PER_DAY).toISOString() : null;
  const expiredByClass =
    cutoff === null ? [] : classCounts(database, ["at_ms < epoch_ms(?)"], [cutoff]);
  return {
    total: Number(summary.total),
    oldestAt: summary.oldestAt ?? null,
    newestAt: summary.newestAt ?? null,
    retentionDays,
    cutoff,
    expired: expiredByClass.reduce((sum, entry) => sum + entry.count, 0),
    expiredByClass,
    byClass: classCounts(database, [], []),
  };
}

export interface StoredEventPrune {
  readonly scope: EventPruneScope;
  /** Exclusive upper bound on `at`; null for scope "all" or disabled retention. */
  readonly cutoff: string | null;
  readonly eventClass: EventClassId | null;
  readonly dryRun: boolean;
  readonly actor: string;
  /** ISO 8601 of the operation and the marker event. */
  readonly at: string;
  readonly retentionDays: number;
}

/**
 * Delete events in one transaction, dropping and recreating the append-only
 * delete trigger around the DELETE. The trigger is part of the invariant, so a
 * missing one refuses the prune rather than being silently recreated.
 */
export function pruneEvents(options: StoredEventPrune): EventPruneResponse {
  return tx((database) => {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (options.scope !== EVENT_PRUNE_SCOPE.all) {
      if (options.cutoff === null) {
        return {
          dryRun: options.dryRun,
          scope: options.scope,
          retentionDays: options.retentionDays,
          cutoff: null,
          eventClass: options.eventClass,
          matched: 0,
          deleted: 0,
          remaining: totalEvents(database),
          oldestAt: null,
          newestAt: null,
          byClass: [],
          prunedAt: options.at,
          markerEventId: null,
        };
      }
      where.push("at_ms < epoch_ms(?)");
      params.push(options.cutoff);
    }
    if (options.eventClass !== null) {
      if (!isEventClassId(options.eventClass)) {
        throw new TypeError(`eventClass is not a known class (got ${String(options.eventClass)})`);
      }
      where.push(classCondition(options.eventClass, params));
    }
    const whereSql = where.length === 0 ? "" : ` WHERE ${where.join(" AND ")}`;
    const matchedRow = database
      .prepare(
        `SELECT COUNT(*) AS count, MIN(at_ms) AS oldestAt, MAX(at_ms) AS newestAt FROM events${whereSql}`,
      )
      .get(...params) as { count: number; oldestAt: number | null; newestAt: number | null };
    const matched = Number(matchedRow.count);
    const total = totalEvents(database);
    const byClass = matched === 0 ? [] : classCounts(database, where, params);
    const base: EventPruneResponse = {
      dryRun: options.dryRun,
      scope: options.scope,
      retentionDays: options.retentionDays,
      cutoff: options.cutoff,
      eventClass: options.eventClass,
      matched,
      deleted: 0,
      remaining: total - matched,
      oldestAt: matchedRow.oldestAt === null ? null : new Date(matchedRow.oldestAt).toISOString(),
      newestAt: matchedRow.newestAt === null ? null : new Date(matchedRow.newestAt).toISOString(),
      byClass,
      prunedAt: options.at,
      markerEventId: null,
    };
    if (options.dryRun || matched === 0) return base;

    const trigger = database
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'events_append_only_delete'",
      )
      .get() as { sql: string | null } | undefined;
    if (trigger === undefined || typeof trigger.sql !== "string") {
      throw new Error("the events append-only delete trigger is missing; refusing to prune");
    }
    database.exec("DROP TRIGGER events_append_only_delete");
    let deleted = 0;
    try {
      const result = database.prepare(`DELETE FROM events${whereSql}`).run(...params);
      deleted = Number(result.changes);
    } finally {
      database.exec(trigger.sql);
    }
    const remaining = total - deleted;
    const marker = appendEvent({
      type: EVENT_PRUNED_TYPE,
      actor: options.actor,
      at: options.at,
      payload: {
        scope: options.scope,
        eventClass: options.eventClass,
        cutoff: options.cutoff,
        deleted,
        remaining,
        retentionDays: options.retentionDays,
        byClass: byClass.map((entry) => ({ eventClass: entry.eventClass, count: entry.count })),
      },
    });
    return { ...base, deleted, remaining, markerEventId: marker.id };
  });
}
