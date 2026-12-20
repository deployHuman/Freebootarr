/**
 * The persistent half of the metadata payload cache.
 *
 * `metadata/cache.ts` owns the cache policy (TTL, ceilings, stale grace); this
 * module owns the rows. Keeping the two apart means the cache is testable with
 * an in-memory store and this store is testable without a provider.
 *
 * Every function is deliberately quiet about failure: a cache row that cannot
 * be read or written is not worth failing a lookup over, so the cache calls
 * these inside its own guard and treats `null` as "not cached".
 */

import { db, tx } from "../db.js";
import { tryParseJson } from "../json.js";
import type {
  CachedPayload,
  PayloadCachePruneOptions,
  PayloadCacheStore,
} from "../metadata/cache.js";

export interface MetadataPayloadCacheStats {
  readonly provider: string;
  readonly entries: number;
  readonly bytes: number;
  /** Rows whose TTL passed; still kept for a short time as an outage fallback. */
  readonly expired: number;
  readonly oldestFetchedAt: string | null;
  readonly newestFetchedAt: string | null;
}

interface PayloadRow {
  readonly payload_json: string;
  readonly fetched_at_ms: number;
  readonly expires_at_ms: number;
  readonly bytes: number;
}

interface StatsRow {
  readonly provider: string;
  readonly entries: number;
  readonly bytes: number;
  readonly expired: number;
  readonly oldest: number | null;
  readonly newest: number | null;
}

interface ExistingRow {
  readonly cache_key: string;
  readonly bytes: number;
}

function named(value: string): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function millis(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

/** One stored payload, expired or not: the cache decides freshness. */
export function readMetadataPayload(provider: string, cacheKey: string): CachedPayload | null {
  if (!named(provider) || !named(cacheKey)) return null;
  const row = db()
    .prepare(
      `SELECT payload_json, fetched_at_ms, expires_at_ms, bytes
         FROM metadata_payload_cache
        WHERE provider = ? AND cache_key = ?`,
    )
    .get(provider, cacheKey) as PayloadRow | undefined;
  if (row === undefined) return null;
  const parsed = tryParseJson(row.payload_json);
  if (!parsed.ok) return null;
  return {
    payload: parsed.value,
    fetchedAtMs: row.fetched_at_ms,
    expiresAtMs: row.expires_at_ms,
    bytes: row.bytes,
  };
}

export function writeMetadataPayload(
  provider: string,
  cacheKey: string,
  entry: CachedPayload,
): void {
  if (!named(provider) || !named(cacheKey)) return;
  const payloadJson = JSON.stringify(entry.payload);
  if (payloadJson === undefined) return;
  db()
    .prepare(
      `INSERT INTO metadata_payload_cache
         (provider, cache_key, payload_json, fetched_at_ms, expires_at_ms, bytes)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (provider, cache_key) DO UPDATE SET
         payload_json = excluded.payload_json,
         fetched_at_ms = excluded.fetched_at_ms,
         expires_at_ms = excluded.expires_at_ms,
         bytes = excluded.bytes`,
    )
    .run(
      provider,
      cacheKey,
      payloadJson,
      millis(entry.fetchedAtMs),
      millis(entry.expiresAtMs),
      millis(entry.bytes),
    );
}

export function forgetMetadataPayload(provider: string, cacheKey: string): void {
  if (!named(provider) || !named(cacheKey)) return;
  db()
    .prepare("DELETE FROM metadata_payload_cache WHERE provider = ? AND cache_key = ?")
    .run(provider, cacheKey);
}

/**
 * Drops rows too old even to stand in during an outage, then evicts the
 * oldest-fetched rows until the provider is back inside its count and byte
 * ceilings. One transaction so two writers cannot both decide the table fits.
 */
export function pruneMetadataPayloadCache(
  provider: string,
  options: PayloadCachePruneOptions,
): number {
  if (!named(provider)) return 0;
  const cutoff = Math.round(options.now - Math.max(0, options.staleMaxAgeMs));
  return tx((connection) => {
    let removed = Number(
      connection
        .prepare(
          "DELETE FROM metadata_payload_cache WHERE provider = ? AND fetched_at_ms < ?",
        )
        .run(provider, cutoff).changes,
    );
    const rows = connection
      .prepare(
        `SELECT cache_key, bytes
           FROM metadata_payload_cache
          WHERE provider = ?
          ORDER BY fetched_at_ms ASC, cache_key ASC`,
      )
      .all(provider) as unknown as readonly ExistingRow[];
    let bytes = 0;
    for (const row of rows) bytes += row.bytes;
    let count = rows.length;
    if (count <= options.maxEntries && bytes <= options.maxBytes) return removed;

    const remove = connection.prepare(
      "DELETE FROM metadata_payload_cache WHERE provider = ? AND cache_key = ?",
    );
    for (const row of rows) {
      if (count <= options.maxEntries && bytes <= options.maxBytes) break;
      remove.run(provider, row.cache_key);
      count -= 1;
      bytes -= row.bytes;
      removed += 1;
    }
    return removed;
  });
}

/** Row counts per provider for Diagnostics; no payload ever leaves this read. */
export function metadataPayloadCacheStats(
  now: number = Date.now(),
): readonly MetadataPayloadCacheStats[] {
  const rows = db()
    .prepare(
      `SELECT provider,
              COUNT(*) AS entries,
              COALESCE(SUM(bytes), 0) AS bytes,
              COALESCE(SUM(CASE WHEN expires_at_ms <= ? THEN 1 ELSE 0 END), 0) AS expired,
              MIN(fetched_at_ms) AS oldest,
              MAX(fetched_at_ms) AS newest
         FROM metadata_payload_cache
        GROUP BY provider
        ORDER BY provider`,
    )
    .all(now) as unknown as readonly StatsRow[];
  return rows.map((row) => ({
    provider: row.provider,
    entries: row.entries,
    bytes: row.bytes,
    expired: row.expired,
    oldestFetchedAt: row.oldest === null ? null : new Date(row.oldest).toISOString(),
    newestFetchedAt: row.newest === null ? null : new Date(row.newest).toISOString(),
  }));
}

/** The store handed to a provider's `PayloadCache`. */
export function metadataPayloadCacheStore(): PayloadCacheStore {
  return {
    read: readMetadataPayload,
    write: (provider, key, entry) => writeMetadataPayload(provider, key, entry),
    forget: forgetMetadataPayload,
    prune: (provider, options) => {
      pruneMetadataPayloadCache(provider, options);
    },
  };
}
