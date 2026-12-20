/**
 * Downloads found in a configured client that no approved grab accounts for.
 *
 * The import poll matches finished client items against active wanted items
 * and keeps one row per (client, item, wanted) pair: the wanted card reads it
 * and a new row emits `import.outside_match` once instead of every tick.
 */

import { db, tx } from "../db.js";
import type { MediaType } from "../domain.js";
import { EVENT_TYPE } from "../events/types.js";

export const IMPORT_OUTSIDE_MATCH_EVENT = EVENT_TYPE.importOutsideMatch;

export const OUTSIDE_MATCH_HOW = ["hash", "name"] as const;
export type OutsideMatchHow = (typeof OUTSIDE_MATCH_HOW)[number];

export interface OutsideMatchRecord {
  readonly clientId: string;
  readonly itemId: string;
  readonly itemName: string;
  readonly wantedId: string;
  readonly mediaType: MediaType;
  readonly subjectId: string;
  readonly matchedBy: OutsideMatchHow;
  readonly firstSeenAt: number;
  readonly lastSeenAt: number;
}

export interface OutsideMatchInput {
  readonly clientId: string;
  readonly itemId: string;
  readonly itemName: string;
  readonly wantedId: string;
  readonly mediaType: MediaType;
  readonly subjectId: string;
  readonly matchedBy: OutsideMatchHow;
}

export interface OutsideMatchSyncResult {
  readonly added: readonly OutsideMatchRecord[];
  readonly active: readonly OutsideMatchRecord[];
  readonly removed: number;
}

interface OutsideMatchRow {
  client_id: string;
  item_id: string;
  item_name: string;
  wanted_id: string;
  media_type: MediaType;
  subject_id: string;
  matched_by: OutsideMatchHow;
  first_seen_at_ms: number;
  last_seen_at_ms: number;
}

const COLUMNS =
  "client_id, item_id, item_name, wanted_id, media_type, subject_id, matched_by, first_seen_at_ms, last_seen_at_ms";

function recordFromRow(row: OutsideMatchRow): OutsideMatchRecord {
  return {
    clientId: row.client_id,
    itemId: row.item_id,
    itemName: row.item_name,
    wantedId: row.wanted_id,
    mediaType: row.media_type,
    subjectId: row.subject_id,
    matchedBy: row.matched_by,
    firstSeenAt: Number(row.first_seen_at_ms),
    lastSeenAt: Number(row.last_seen_at_ms),
  };
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

/**
 * Replace the stored matches for the clients that were scanned.
 *
 * A match that is still present keeps its first-seen time and only moves its
 * last-seen time; one that disappeared is removed; a new one is returned in
 * `added` so the caller can log it once. Clients not in `clientIds` are not
 * touched, which is what keeps an unreachable client's matches visible.
 */
export function syncOutsideMatches(
  clientIds: readonly string[],
  matches: readonly OutsideMatchInput[],
  atMs: number,
): OutsideMatchSyncResult {
  if (clientIds.length === 0) return { added: [], active: [], removed: 0 };
  return tx(() => {
      const existing = db()
        .prepare(
          `SELECT ${COLUMNS} FROM outside_matches WHERE client_id IN (${placeholders(clientIds.length)})`,
        )
        .all(...clientIds) as unknown as OutsideMatchRow[];
      const existingByKey = new Map<string, OutsideMatchRecord>();
      for (const row of existing) {
        const record = recordFromRow(row);
        existingByKey.set(`${record.clientId}\u0000${record.itemId}\u0000${record.wantedId}`, record);
      }

      const currentKeys = new Set<string>();
      const inserted = db().prepare(
        `INSERT INTO outside_matches (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (client_id, item_id, wanted_id)
         DO UPDATE SET item_name = excluded.item_name, matched_by = excluded.matched_by,
                       last_seen_at_ms = excluded.last_seen_at_ms`,
      );
      for (const match of matches) {
        const key = `${match.clientId}\u0000${match.itemId}\u0000${match.wantedId}`;
        if (currentKeys.has(key)) continue;
        currentKeys.add(key);
        inserted.run(
          match.clientId,
          match.itemId,
          match.itemName,
          match.wantedId,
          match.mediaType,
          match.subjectId,
          match.matchedBy,
          existingByKey.get(key)?.firstSeenAt ?? atMs,
          atMs,
        );
      }

      let removed = 0;
      const remove = db().prepare(
        "DELETE FROM outside_matches WHERE client_id = ? AND item_id = ? AND wanted_id = ?",
      );
      for (const [key, record] of existingByKey) {
        if (currentKeys.has(key)) continue;
        remove.run(record.clientId, record.itemId, record.wantedId);
        removed += 1;
      }

      const active = db()
        .prepare(
          `SELECT ${COLUMNS} FROM outside_matches WHERE client_id IN (${placeholders(clientIds.length)})
           ORDER BY client_id, item_name, wanted_id`,
        )
        .all(...clientIds) as unknown as OutsideMatchRow[];
      const activeRecords = active.map(recordFromRow);
      const added = activeRecords.filter((record) => {
        const key = `${record.clientId}\u0000${record.itemId}\u0000${record.wantedId}`;
        return !existingByKey.has(key);
      });
      return { added, active: activeRecords, removed };
  });
}

export interface OutsideMatchFilter {
  readonly wantedIds?: readonly string[];
  readonly clientIds?: readonly string[];
}

/** Stored outside matches, newest client/item order; unfiltered reads all. */
export function listOutsideMatches(filter: OutsideMatchFilter = {}): OutsideMatchRecord[] {
  const where: string[] = [];
  const params: string[] = [];
  if (filter.wantedIds !== undefined) {
    if (filter.wantedIds.length === 0) return [];
    where.push(`wanted_id IN (${placeholders(filter.wantedIds.length)})`);
    params.push(...filter.wantedIds);
  }
  if (filter.clientIds !== undefined) {
    if (filter.clientIds.length === 0) return [];
    where.push(`client_id IN (${placeholders(filter.clientIds.length)})`);
    params.push(...filter.clientIds);
  }
  const sql =
    `SELECT ${COLUMNS} FROM outside_matches` +
    (where.length === 0 ? "" : ` WHERE ${where.join(" AND ")}`) +
    " ORDER BY client_id, item_name, wanted_id";
  return (db().prepare(sql).all(...params) as unknown as OutsideMatchRow[]).map(recordFromRow);
}

/**
 * The release info hashes decisions recorded for each subject.
 *
 * A client item whose hash matches one is the same release a search already
 * judged, even when the current scan has no candidate for it.
 */
export function selectDecisionReleaseHashes(
  subjectIds: readonly string[],
): Map<string, ReadonlySet<string>> {
  const wanted = [...new Set(subjectIds.filter((id) => id.length > 0))];
  if (wanted.length === 0) return new Map();
  const rows = db()
    .prepare(
      `SELECT subject_id, release_info_hash FROM decisions
       WHERE release_info_hash IS NOT NULL AND release_info_hash <> ''
         AND subject_id IN (${placeholders(wanted.length)})`,
    )
    .all(...wanted) as unknown as { subject_id: string; release_info_hash: string }[];
  const bySubject = new Map<string, Set<string>>();
  for (const row of rows) {
    const hash = row.release_info_hash.trim().toLowerCase();
    if (hash.length === 0) continue;
    let set = bySubject.get(row.subject_id);
    if (set === undefined) {
      set = new Set();
      bySubject.set(row.subject_id, set);
    }
    set.add(hash);
  }
  return bySubject;
}
