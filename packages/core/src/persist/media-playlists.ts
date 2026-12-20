/**
 * Durable state behind media-server playlists.
 *
 * Two facts live here: which music imports came from automatic discovery (so
 * the monthly Discovery playlist has an honest source), and which playlists
 * Freebootarr created on which server (so it never deletes a playlist a person
 * made). Both are keyed by stable ids; the engine in `playlists/` owns the
 * decisions.
 */

import { db } from "../db.js";

export const MEDIA_PLAYLIST_KINDS = ["new_this_month", "discovery_month"] as const;
export type MediaPlaylistKind = (typeof MEDIA_PLAYLIST_KINDS)[number];

const KIND_SET: ReadonlySet<string> = new Set(MEDIA_PLAYLIST_KINDS);

export function isMediaPlaylistKind(value: unknown): value is MediaPlaylistKind {
  return typeof value === "string" && KIND_SET.has(value);
}

export interface MediaPlaylistRow {
  readonly id: number;
  readonly integrationId: string;
  readonly kind: MediaPlaylistKind;
  readonly period: string;
  readonly name: string;
  readonly remotePlaylistId: string | null;
  readonly ownerUserId: string | null;
  readonly itemCount: number;
  readonly lastSyncedAt: string | null;
  readonly lastError: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface RawPlaylistRow {
  id: number;
  integration_id: string;
  kind: string;
  period: string;
  name: string;
  remote_playlist_id: string | null;
  owner_user_id: string | null;
  item_count: number;
  last_synced_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

function rowOf(raw: RawPlaylistRow): MediaPlaylistRow {
  return {
    id: raw.id,
    integrationId: raw.integration_id,
    kind: raw.kind as MediaPlaylistKind,
    period: raw.period,
    name: raw.name,
    remotePlaylistId: raw.remote_playlist_id,
    ownerUserId: raw.owner_user_id,
    itemCount: raw.item_count,
    lastSyncedAt: raw.last_synced_at,
    lastError: raw.last_error,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
  };
}

const ROW_COLUMNS =
  "id, integration_id, kind, period, name, remote_playlist_id, owner_user_id, " +
  "item_count, last_synced_at, last_error, created_at, updated_at";

export function selectMediaPlaylists(integrationId?: string): MediaPlaylistRow[] {
  const database = db();
  const rows =
    integrationId === undefined
      ? (database
          .prepare(`SELECT ${ROW_COLUMNS} FROM media_playlists ORDER BY integration_id, kind, period`)
          .all() as unknown as RawPlaylistRow[])
      : (database
          .prepare(
            `SELECT ${ROW_COLUMNS} FROM media_playlists WHERE integration_id = ? ORDER BY kind, period`,
          )
          .all(integrationId) as unknown as RawPlaylistRow[]);
  return rows.map(rowOf);
}

export function selectMediaPlaylist(
  integrationId: string,
  kind: MediaPlaylistKind,
  period: string,
): MediaPlaylistRow | null {
  const raw = db()
    .prepare(
      `SELECT ${ROW_COLUMNS} FROM media_playlists
       WHERE integration_id = ? AND kind = ? AND period = ?`,
    )
    .get(integrationId, kind, period) as unknown as RawPlaylistRow | undefined;
  return raw === undefined ? null : rowOf(raw);
}

export interface MediaPlaylistUpsert {
  readonly integrationId: string;
  readonly kind: MediaPlaylistKind;
  readonly period: string;
  readonly name: string;
  readonly remotePlaylistId: string | null;
  readonly ownerUserId: string | null;
  readonly itemCount: number;
  readonly lastSyncedAt: string | null;
  readonly lastError: string | null;
  readonly at: string;
}

export function upsertMediaPlaylist(input: MediaPlaylistUpsert): MediaPlaylistRow {
  const database = db();
  const existing = selectMediaPlaylist(input.integrationId, input.kind, input.period);
  if (existing === null) {
    database
      .prepare(
        `INSERT INTO media_playlists
           (integration_id, kind, period, name, remote_playlist_id, owner_user_id,
            item_count, last_synced_at_ms, last_error, created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, epoch_ms(?), ?, epoch_ms(?), epoch_ms(?))`,
      )
      .run(
        input.integrationId,
        input.kind,
        input.period,
        input.name,
        input.remotePlaylistId,
        input.ownerUserId,
        input.itemCount,
        input.lastSyncedAt,
        input.lastError,
        input.at,
        input.at,
      );
  } else {
    database
      .prepare(
        `UPDATE media_playlists
         SET name = ?, remote_playlist_id = ?, owner_user_id = ?, item_count = ?,
             last_synced_at_ms = epoch_ms(?), last_error = ?, updated_at_ms = epoch_ms(?)
         WHERE id = ?`,
      )
      .run(
        input.name,
        input.remotePlaylistId,
        input.ownerUserId,
        input.itemCount,
        input.lastSyncedAt,
        input.lastError,
        input.at,
        existing.id,
      );
  }
  const saved = selectMediaPlaylist(input.integrationId, input.kind, input.period);
  if (saved === null) throw new Error("the media playlist row was not written");
  return saved;
}

export function deleteMediaPlaylistRow(id: number): void {
  db().prepare("DELETE FROM media_playlists WHERE id = ?").run(id);
}

export function deleteMediaPlaylistsForIntegration(integrationId: string): number {
  const result = db()
    .prepare("DELETE FROM media_playlists WHERE integration_id = ?")
    .run(integrationId);
  return Number(result.changes);
}

export interface MusicDiscoveryAdditionInput {
  readonly decisionId: number;
  readonly wantedId: string | null;
  readonly subjectId: string;
  readonly discoveryRunId: string | null;
  readonly importedAt: string;
}

export function recordMusicDiscoveryAddition(input: MusicDiscoveryAdditionInput): void {
  db()
    .prepare(
      `INSERT INTO music_discovery_additions
         (decision_id, wanted_id, subject_id, discovery_run_id, imported_at_ms)
       VALUES (?, ?, ?, ?, epoch_ms(?))
       ON CONFLICT(decision_id) DO UPDATE SET
         wanted_id = COALESCE(excluded.wanted_id, music_discovery_additions.wanted_id),
         subject_id = excluded.subject_id,
         discovery_run_id = COALESCE(excluded.discovery_run_id, music_discovery_additions.discovery_run_id),
         imported_at_ms = MIN(music_discovery_additions.imported_at_ms, excluded.imported_at_ms)`,
    )
    .run(input.decisionId, input.wantedId, input.subjectId, input.discoveryRunId, input.importedAt);
}

export interface MusicDiscoveryBackfillItem {
  readonly subjectId: string;
  readonly wantedId: string | null;
  readonly runId: string | null;
}

/**
 * Backfill rows for discovery imports that were recorded before the additions
 * table existed (or before this build). Looks up the import's decision through
 * the library ledger rather than guessing from a name.
 */
export function backfillMusicDiscoveryAdditions(
  items: readonly MusicDiscoveryBackfillItem[],
): number {
  if (items.length === 0) return 0;
  const database = db();
  const lookup = database.prepare(
    `SELECT decision_id, MIN(recorded_at) AS imported_at
     FROM library_entries
     WHERE media_type = 'music' AND origin = 'import' AND subject_id = ? AND decision_id IS NOT NULL
     GROUP BY decision_id
     ORDER BY imported_at ASC
     LIMIT 1`,
  );
  const exists = database.prepare(
    "SELECT 1 AS present FROM music_discovery_additions WHERE decision_id = ?",
  );
  let inserted = 0;
  for (const item of items) {
    const row = lookup.get(item.subjectId) as
      | { decision_id: number; imported_at: string }
      | undefined;
    if (row === undefined) continue;
    if (exists.get(row.decision_id) !== undefined) continue;
    recordMusicDiscoveryAddition({
      decisionId: row.decision_id,
      wantedId: item.wantedId,
      subjectId: item.subjectId,
      discoveryRunId: item.runId,
      importedAt: row.imported_at,
    });
    inserted += 1;
  }
  return inserted;
}

export interface ImportedMusicRow {
  readonly path: string;
  readonly recordedAt: string;
  readonly decisionId: number;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly releaseMbid: string | null;
}

export interface ImportedMusicQuery {
  /** Inclusive ISO instant. */
  readonly from: string;
  /** Exclusive ISO instant. */
  readonly to: string;
  /** Restrict to imports recorded as automatic-discovery additions. */
  readonly discoveryOnly: boolean;
}

/**
 * Every music file Freebootarr imported in one window, in import order.
 *
 * The window is the import's own recorded time, never the media server's
 * DateCreated: a scan re-stamps the whole library and would make the past year
 * look "new".
 */
export function selectImportedMusic(query: ImportedMusicQuery): ImportedMusicRow[] {
  const discoveryClause = query.discoveryOnly
    ? "AND le.decision_id IN (SELECT decision_id FROM music_discovery_additions)"
    : "";
  const rows = db()
    .prepare(
      `SELECT le.path AS path,
              le.recorded_at AS recordedAt,
              le.decision_id AS decisionId,
              le.subject_id AS subjectId,
              le.subject_name AS subjectName,
              (SELECT me.release_mbid FROM music_enrichment me
                WHERE me.subject_id = le.subject_id AND me.release_mbid IS NOT NULL
                ORDER BY me.updated_at_ms DESC LIMIT 1) AS releaseMbid
       FROM library_entries le
       WHERE le.media_type = 'music'
         AND le.origin = 'import'
         AND le.recorded_at_ms >= epoch_ms(?)
         AND le.recorded_at_ms < epoch_ms(?)
         AND le.decision_id IS NOT NULL
         ${discoveryClause}
       ORDER BY le.recorded_at_ms ASC, le.path ASC`,
    )
    .all(query.from, query.to) as unknown as ImportedMusicRow[];
  return rows.map((row) => ({ ...row }));
}
