/**
 * Read-only aggregates over the record.
 *
 * These live under `persist/` because they execute SQL; the shapes they return
 * (`DecisionStats`, `EventStats`, `SystemInfo`) stay in `stats.ts`, which
 * re-exports the functions. Every number here is derived, not stored, so it
 * cannot drift from the rows it summarises.
 *
 * Each function takes an optional connection. Passing one is deliberate: a
 * caller holding a test connection or a read-only handle must be able to ask
 * for the same numbers without this module reaching for the process singleton.
 * With no argument the shared `db()` connection is used.
 *
 * Single-writer only, like every store here: this opens the process `db()`
 * connection and never a second one. A worker gets an HTTP port, not this file.
 */

import { userVersion, type DatabaseSync } from "../db.js";
import { requireDatabase } from "./fields.js";
import { dbPath, stateDir } from "../paths.js";
import { LATEST_VERSION, MIGRATIONS } from "../migrations.js";
import { isGate, isMediaType, isOutcome, type Gate, type MediaType, type Outcome } from "../domain.js";
import type {
  DecisionStats,
  DecisionStatsOptions,
  EventStats,
  SystemInfo,
} from "../stats.js";

function countBy(
  database: DatabaseSync,
  sql: string,
  params: (string | number)[] = [],
): { key: string; count: number }[] {
  const rows = database.prepare(sql).all(...params) as unknown as {
    key: string | null;
    count: number;
  }[];
  return rows
    .filter((row) => row.key !== null)
    .map((row) => ({ key: String(row.key), count: Number(row.count) }));
}

export function decisionStats(
  options: DecisionStatsOptions = {},
  database?: DatabaseSync,
): DecisionStats {
  const connection = requireDatabase(database);
  const since = options.since ?? null;
  const top = Math.min(Math.max(Math.trunc(options.top ?? 8), 1), 50);
  const where = since === null ? "" : " WHERE at_ms >= epoch_ms(?)";
  const params: (string | number)[] = since === null ? [] : [since];

  const totalRow = connection
    .prepare(`SELECT COUNT(*) AS c FROM decisions${where}`)
    .get(...params) as { c: number };

  const byOutcome: Partial<Record<Outcome, number>> = {};
  for (const row of countBy(
    connection,
    `SELECT outcome AS key, COUNT(*) AS count FROM decisions${where} GROUP BY outcome`,
    params,
  )) {
    if (isOutcome(row.key)) byOutcome[row.key] = row.count;
  }

  const byMediaType: Partial<Record<MediaType, number>> = {};
  for (const row of countBy(
    connection,
    `SELECT media_type AS key, COUNT(*) AS count FROM decisions${where} GROUP BY media_type`,
    params,
  )) {
    if (isMediaType(row.key)) byMediaType[row.key] = row.count;
  }

  const gateWhere = since === null ? " WHERE gate IS NOT NULL" : " WHERE gate IS NOT NULL AND at_ms >= epoch_ms(?)";
  const byGate = countBy(
    connection,
    `SELECT gate AS key, COUNT(*) AS count FROM decisions${gateWhere} GROUP BY gate ORDER BY count DESC, gate ASC LIMIT ?`,
    [...params, top],
  )
    .filter((row) => isGate(row.key))
    .map((row) => ({ gate: row.key as Gate, count: row.count }));

  const reasonsWhere =
    since === null
      ? " WHERE decisions.reasons_json IS NOT NULL"
      : " WHERE decisions.reasons_json IS NOT NULL AND decisions.at_ms >= epoch_ms(?)";
  const reasonRows = connection
    .prepare(
      `SELECT json_extract(value, '$.code') AS key, COUNT(*) AS count
         FROM decisions, json_each(decisions.reasons_json)${reasonsWhere}
        GROUP BY key ORDER BY count DESC, key ASC LIMIT ?`,
    )
    .all(...params, top) as unknown as { key: string | null; count: number }[];
  const byReasonCode = reasonRows
    .filter((row) => row.key !== null && isGate(row.key))
    .map((row) => ({ code: row.key as Gate, count: Number(row.count) }));

  const latestRow = connection
    .prepare(`SELECT at AS latest FROM decisions${where} ORDER BY at_ms DESC LIMIT 1`)
    .get(...params) as { latest: string } | undefined;

  return {
    total: Number(totalRow.c),
    byOutcome,
    byMediaType,
    byGate,
    byReasonCode,
    latestAt: latestRow?.latest ?? null,
    since,
  };
}

export function eventStats(database?: DatabaseSync): EventStats {
  const connection = requireDatabase(database);
  const row = connection
    .prepare(`SELECT (SELECT COUNT(*) FROM events) AS c, (SELECT MAX(id) FROM events) AS latestId,
      (SELECT at FROM events ORDER BY at_ms DESC LIMIT 1) AS latestAt`)
    .get() as { c: number; latestId: number | null; latestAt: string | null };

  return {
    total: Number(row.c),
    latestId: row.latestId === null ? null : Number(row.latestId),
    latestAt: row.latestAt ?? null,
  };
}

/**
 * The version of the SQLite library the connection is using.
 *
 * A failed read is null, never a throw: the diagnostics that carry this field
 * exist to report on a database that may itself be the problem, and a status
 * route that 500s because one query failed is a status route that cannot
 * describe the failure.
 */
function sqliteVersionOf(connection: DatabaseSync): string | null {
  try {
    const row = connection.prepare("SELECT sqlite_version() AS version").get() as
      | { version: string }
      | undefined;
    return row?.version ?? null;
  } catch {
    return null;
  }
}

export function systemInfo(database?: DatabaseSync): SystemInfo {
  const connection = requireDatabase(database);
  const schema = userVersion(connection);

  return {
    schema,
    latestSchema: LATEST_VERSION,
    migrations: MIGRATIONS.map((migration) => ({
      version: migration.version,
      name: migration.name,
      // The runner skips exactly these (`migrations.ts`), so this is the same
      // answer it would give, not a second opinion.
      applied: migration.version <= schema,
    })),
    dbPath: dbPath(),
    stateDir: stateDir(),
    pending: schema < LATEST_VERSION,
    sqliteVersion: sqliteVersionOf(connection),
  };
}
