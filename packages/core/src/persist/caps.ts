/**
 * Durable capability snapshots: the `indexer_caps` table.
 *
 * `indexers/caps-cache.ts` is the process cache; this store is what lets a
 * restart answer a search before the caps endpoint does. One row per cache key
 * (`<id>@<origin><pathname>`), written on a successful load and read only when
 * memory has nothing.
 *
 * The document round-trip is the only thing that is not plain JSON: the cache
 * holds `declared` as a `ReadonlySet<number>`, so the codec writes a sorted
 * array and rebuilds the set on read. Sorting makes a row byte-stable for the
 * same declaration, which makes a diff of two rows meaningful.
 *
 * Two rules keep a broken row from breaking search:
 * - an undecodable document is deleted, logged as a warning and read as absent;
 * - a database that is missing or not yet migrated is treated as absent. The
 *   snapshot is an optimization; a search must still work without it.
 *
 * Single-writer only, like every store here: this opens the process `db()`
 * connection and never a second one. A worker gets an HTTP port, not this file.
 */

import fs from "node:fs";

import { db, dbPath, type DatabaseSync } from "../db.js";
import { capsCacheKeyParts, type CapsCacheKeyParts } from "../indexers/caps-key.js";
import type {
  CapsCacheStoredEntry,
  CapsCacheStore,
  IndexerCapsDocument,
} from "../indexers/caps-cache.js";
import {
  indexerCapabilities,
  type IndexerCapabilities,
} from "../indexers/types.js";
import { stderrLogger } from "../logs/root.js";
import { isRecord, tryParseJson } from "../json.js";
import { messageOf } from "../errors.js";

const log = stderrLogger("indexer-caps");

const SELECT_ROW = `
  SELECT cache_key, indexer_id, endpoint, document_json, fetched_at, last_error
  FROM indexer_caps
  WHERE cache_key = ?
`;

const UPSERT_ROW = `
  INSERT INTO indexer_caps
    (cache_key, indexer_id, endpoint, document_json, fetched_at_ms, last_error)
  VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(cache_key) DO UPDATE SET
    indexer_id = excluded.indexer_id,
    endpoint = excluded.endpoint,
    document_json = excluded.document_json,
    fetched_at_ms = excluded.fetched_at_ms,
    last_error = excluded.last_error
`;

const DELETE_ROW = "DELETE FROM indexer_caps WHERE cache_key = ?";
const DELETE_ALL = "DELETE FROM indexer_caps";

interface CapsRow {
  cache_key: string;
  indexer_id: string;
  endpoint: string;
  document_json: string;
  fetched_at: number;
  last_error: string | null;
}

/** The table is absent until the migration runs; that is not a failure. */
function isMissingTable(error: unknown): boolean {
  return error instanceof Error && /no such table: indexer_caps/i.test(error.message);
}

/**
 * A cache read must not create the database: before the first migration the
 * table cannot exist, and a test that never configured a state directory should
 * not leave one behind. Once the file exists this is the shared `db()`
 * connection, the same one every other store uses.
 */
function connection(): DatabaseSync | null {
  if (!fs.existsSync(dbPath())) return null;
  try {
    return db();
  } catch (error) {
    log.warn("capability snapshot database is unavailable", { error: messageOf(error) });
    return null;
  }
}

/**
 * `declared` is a `ReadonlySet<number>` in memory, so it is written as a sorted
 * array. Everything else is already plain JSON.
 */
export function encodeCapsDocument(document: IndexerCapsDocument): string {
  return JSON.stringify({
    capabilities: document.capabilities,
    declared: [...document.declared].sort((left, right) => left - right),
  });
}

/**
 * Rebuilds the document, set included. Throws on anything that is not a
 * document this module wrote; the caller discards the row and reads it as
 * absent, because trusting a half-parsed snapshot is how every search breaks.
 */
export function decodeCapsDocument(json: string): IndexerCapsDocument {
  const parsed = tryParseJson(json);
  if (!parsed.ok) {
    throw new TypeError("capability snapshot is not valid JSON");
  }
  const document = parsed.value;
  if (!isRecord(document)) {
    throw new TypeError("capability snapshot must be a JSON object");
  }

  const declared = document.declared;
  if (!Array.isArray(declared)) {
    throw new TypeError("capability snapshot declared must be an array");
  }
  const ids: number[] = [];
  for (const id of declared) {
    if (typeof id !== "number" || !Number.isInteger(id) || id < 0) {
      throw new TypeError("capability snapshot declared must contain non-negative integers");
    }
    ids.push(id);
  }

  const capabilities = document.capabilities;
  if (!isRecord(capabilities)) {
    throw new TypeError("capability snapshot capabilities must be an object");
  }

  return {
    capabilities: indexerCapabilities(capabilities as unknown as IndexerCapabilities),
    declared: new Set(ids),
  };
}

export class SqlCapsStore implements CapsCacheStore<IndexerCapsDocument> {
  /** The stored row, or null when absent, unreadable or not yet migrated. */
  read(key: string): CapsCacheStoredEntry<IndexerCapsDocument> | null {
    const database = connection();
    if (database === null) return null;

    let row: CapsRow | undefined;
    try {
      row = database.prepare(SELECT_ROW).get(key) as CapsRow | undefined;
    } catch (error) {
      if (!isMissingTable(error)) {
        log.warn("capability snapshot could not be read", { key, error: messageOf(error) });
      }
      return null;
    }
    if (row === undefined) return null;

    try {
      if (
        typeof row.fetched_at !== "number" ||
        !Number.isInteger(row.fetched_at) ||
        row.fetched_at < 0 ||
        row.fetched_at > Number.MAX_SAFE_INTEGER
      ) {
        throw new TypeError("capability snapshot fetched_at must be a non-negative epoch-ms integer");
      }
      return {
        value: decodeCapsDocument(row.document_json),
        fetchedAt: row.fetched_at,
        lastError: row.last_error,
      };
    } catch (error) {
      // A corrupt row must not make every search fail: discard it, say so, and
      // let the caller fetch a fresh document.
      log.warn("discarding an unreadable capability snapshot", {
        key,
        indexerId: row.indexer_id,
        error: messageOf(error),
      });
      this.#delete(database, key);
      return null;
    }
  }

  /** Upsert on the cache key: a successful refresh replaces the row and moves `fetched_at`. */
  write(key: string, entry: CapsCacheStoredEntry<IndexerCapsDocument>): void {
    const database = connection();
    if (database === null) return;

    let parts: CapsCacheKeyParts;
    try {
      parts = capsCacheKeyParts(key);
    } catch (error) {
      log.warn("capability snapshot key is not a cache key", { key, error: messageOf(error) });
      return;
    }

    try {
      database
        .prepare(UPSERT_ROW)
        .run(
          key,
          parts.indexerId,
          parts.endpoint,
          encodeCapsDocument(entry.value),
          entry.fetchedAt,
          entry.lastError,
        );
    } catch (error) {
      if (!isMissingTable(error)) {
        log.warn("capability snapshot could not be written", { key, error: messageOf(error) });
      }
    }
  }

  /** Test isolation only: a real process never drops a stored snapshot. */
  clear(): void {
    const database = connection();
    if (database === null) return;
    try {
      database.prepare(DELETE_ALL).run();
    } catch (error) {
      if (!isMissingTable(error)) {
        log.warn("capability snapshots could not be cleared", { error: messageOf(error) });
      }
    }
  }

  #delete(database: DatabaseSync, key: string): void {
    try {
      database.prepare(DELETE_ROW).run(key);
    } catch (error) {
      if (!isMissingTable(error)) {
        log.warn("unreadable capability snapshot could not be deleted", {
          key,
          error: messageOf(error),
        });
      }
    }
  }
}
