/**
 * The compatibility surface's own rows: created titles and episode monitors.
 *
 * A created title is a monitored row, not a library placement; the placements
 * stay in `library_entries`. The schema reserves ids above one billion for
 * these rows so a compat id and a library row id cannot collide.
 */

import type { MediaType } from "../domain.js";
import { db, tx, type DatabaseSync } from "../db.js";

export interface CompatTitleRecord {
  readonly id: number;
  readonly catalogKey: string;
  readonly mediaType: "tv" | "movie";
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly title: string;
  readonly monitored: boolean;
  readonly qualityProfileId: number | null;
  readonly rootFolderPath: string;
  readonly addedAt: string;
  readonly updatedAt: string;
}

export interface CompatTitleInput {
  readonly catalogKey: string;
  readonly mediaType: "tv" | "movie";
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly title: string;
  readonly monitored: boolean;
  readonly qualityProfileId?: number | null | undefined;
  readonly rootFolderPath?: string | undefined;
  readonly at: string;
}

const TITLE_COLUMNS =
  "id, catalog_key, media_type, subject_kind, subject_id, title, monitored, " +
  "quality_profile_id, root_folder_path, added_at, updated_at";

interface CompatTitleRow {
  id: number;
  catalog_key: string;
  media_type: string;
  subject_kind: string;
  subject_id: string;
  title: string;
  monitored: number;
  quality_profile_id: number | null;
  root_folder_path: string;
  added_at: string;
  updated_at: string;
}

function titleFromRow(row: CompatTitleRow): CompatTitleRecord {
  if (row.media_type !== "tv" && row.media_type !== "movie") {
    throw new Error(`compat_titles.media_type holds an unknown value: ${row.media_type}`);
  }
  return {
    id: Number(row.id),
    catalogKey: row.catalog_key,
    mediaType: row.media_type,
    subjectKind: row.subject_kind,
    subjectId: row.subject_id,
    title: row.title,
    monitored: row.monitored === 1,
    qualityProfileId: row.quality_profile_id === null ? null : Number(row.quality_profile_id),
    rootFolderPath: row.root_folder_path,
    addedAt: row.added_at,
    updatedAt: row.updated_at,
  };
}

export function selectCompatTitles(mediaType?: MediaType): CompatTitleRecord[] {
  const rows =
    mediaType === undefined
      ? (db()
          .prepare(`SELECT ${TITLE_COLUMNS} FROM compat_titles ORDER BY added_at_ms DESC, id DESC`)
          .all() as unknown as CompatTitleRow[])
      : mediaType === "tv" || mediaType === "movie"
        ? (db()
            .prepare(
              `SELECT ${TITLE_COLUMNS} FROM compat_titles WHERE media_type = ? ORDER BY added_at_ms DESC, id DESC`,
            )
            .all(mediaType) as unknown as CompatTitleRow[])
        : [];
  return rows.map(titleFromRow);
}

export function selectCompatTitleById(id: number): CompatTitleRecord | null {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const row = db()
    .prepare(`SELECT ${TITLE_COLUMNS} FROM compat_titles WHERE id = ?`)
    .get(id) as unknown as CompatTitleRow | undefined;
  return row === undefined ? null : titleFromRow(row);
}

export function selectCompatTitleByCatalogKey(catalogKey: string): CompatTitleRecord | null {
  const row = db()
    .prepare(`SELECT ${TITLE_COLUMNS} FROM compat_titles WHERE catalog_key = ?`)
    .get(catalogKey) as unknown as CompatTitleRow | undefined;
  return row === undefined ? null : titleFromRow(row);
}

/** Insert or update one compat title by its catalog key. */
export function writeCompatTitle(input: CompatTitleInput): {
  readonly record: CompatTitleRecord;
  readonly created: boolean;
} {
  const existing = selectCompatTitleByCatalogKey(input.catalogKey);
  const qualityProfileId = input.qualityProfileId ?? null;
  const rootFolderPath = input.rootFolderPath ?? "";
  if (existing === null) {
    const result = db()
      .prepare(
        `INSERT INTO compat_titles
           (id, catalog_key, media_type, subject_kind, subject_id, title, monitored,
            quality_profile_id, root_folder_path, added_at_ms, updated_at_ms)
         VALUES ((SELECT coalesce(max(id), 1000000000) + 1 FROM compat_titles),
                 ?, ?, ?, ?, ?, ?, ?, ?, epoch_ms(?), epoch_ms(?))`,
      )
      .run(
        input.catalogKey,
        input.mediaType,
        input.subjectKind,
        input.subjectId,
        input.title,
        input.monitored ? 1 : 0,
        qualityProfileId,
        rootFolderPath,
        input.at,
        input.at,
      );
    const record = selectCompatTitleById(Number(result.lastInsertRowid));
    if (record === null) throw new Error("the compat title row vanished after insert");
    return { record, created: true };
  }
  db()
    .prepare(
      `UPDATE compat_titles
          SET title = ?, monitored = ?, quality_profile_id = ?, root_folder_path = ?, updated_at_ms = epoch_ms(?)
        WHERE id = ?`,
    )
    .run(
      input.title,
      input.monitored ? 1 : 0,
      qualityProfileId ?? existing.qualityProfileId,
      input.rootFolderPath ?? existing.rootFolderPath,
      input.at,
      existing.id,
    );
  const record = selectCompatTitleById(existing.id);
  if (record === null) throw new Error("the compat title row vanished after update");
  return { record, created: false };
}

export interface CompatEpisodeMonitorRecord {
  readonly seriesKey: string;
  readonly episodeKey: string;
  readonly monitored: boolean;
  readonly updatedAt: string;
}

export function selectCompatEpisodeMonitors(
  seriesKey?: string,
): CompatEpisodeMonitorRecord[] {
  const rows =
    seriesKey === undefined
      ? (db()
          .prepare(
            `SELECT series_key, episode_key, monitored, updated_at
               FROM compat_episode_monitors ORDER BY series_key, episode_key`,
          )
          .all() as unknown as {
          series_key: string;
          episode_key: string;
          monitored: number;
          updated_at: string;
        }[])
      : (db()
          .prepare(
            `SELECT series_key, episode_key, monitored, updated_at
               FROM compat_episode_monitors WHERE series_key = ? ORDER BY episode_key`,
          )
          .all(seriesKey) as unknown as {
          series_key: string;
          episode_key: string;
          monitored: number;
          updated_at: string;
        }[]);
  return rows.map((row) => ({
    seriesKey: row.series_key,
    episodeKey: row.episode_key,
    monitored: row.monitored === 1,
    updatedAt: row.updated_at,
  }));
}

/** Write one batch of episode monitor overrides in a single transaction. */
export function writeCompatEpisodeMonitors(
  seriesKey: string,
  entries: readonly { readonly episodeKey: string; readonly monitored: boolean }[],
  at: string,
): void {
  if (entries.length === 0) return;
  tx((database: DatabaseSync) => {
    const statement = database.prepare(
      `INSERT INTO compat_episode_monitors (series_key, episode_key, monitored, updated_at_ms)
       VALUES (?, ?, ?, epoch_ms(?))
       ON CONFLICT (series_key, episode_key) DO UPDATE SET
         monitored = excluded.monitored,
         updated_at_ms = excluded.updated_at_ms`,
    );
    for (const entry of entries) {
      statement.run(seriesKey, entry.episodeKey, entry.monitored ? 1 : 0, at);
    }
  });
}
