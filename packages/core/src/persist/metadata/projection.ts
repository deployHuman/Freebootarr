import { db, tx, type DatabaseSync } from "../../db.js";
import type { MediaType } from "../../domain.js";
import type {
  CatalogCounts,
  CatalogSort,
  CatalogStatus,
  CatalogTracking,
} from "../../library/catalog.js";
import { statusFromRow } from "./parse.js";
import type {
  CatalogProjectionRow,
  CatalogProjectionTitle,
} from "./rows.js";

const PROJECTION_COLUMNS =
  "catalog_key, media_type, subject_kind, subject_id, name, name_fold, subject_id_fold, " +
  "status, tracking, priority, file_count, total_bytes, wanted_count, quality_labels_json, " +
  "metadata_state, year, last_added_at, rank_recent, rank_title, rank_year, rank_priority, " +
  "rank_size";

function projectionSortColumn(sort: CatalogSort): string {
  switch (sort) {
    case "title":
      return "rank_title";
    case "year":
      return "rank_year";
    case "priority":
      return "rank_priority";
    case "size":
      return "rank_size";
    case "recent":
    default:
      return "rank_recent";
  }
}

/**
 * What the projection was built from: the source version it saw and the wanted
 * store's revision. A read that disagrees rebuilds before answering.
 */
export interface CatalogProjectionStamp {
  readonly version: number;
  readonly builtVersion: number;
  readonly wantedRevision: string | null;
}

export function selectCatalogProjectionStamp(): CatalogProjectionStamp {
  const row = db()
    .prepare("SELECT version, built_version, wanted_revision FROM catalog_state WHERE singleton = 1")
    .get() as unknown as
    | { version: number; built_version: number; wanted_revision: string | null }
    | undefined;
  if (row === undefined) {
    throw new Error("catalog_state has no row; the baseline schema seeds it");
  }
  return {
    version: row.version,
    builtVersion: row.built_version,
    wantedRevision: row.wanted_revision,
  };
}

/**
 * Replace the read model in one transaction.
 *
 * The rows and the version they were built from commit together, so a crash
 * leaves either the previous projection with its previous stamp or the new one
 * with its new stamp. The version read at the start of the rebuild is the one
 * recorded: a write that lands while the sources are being read bumps the
 * counter again, and the next read sees the mismatch and rebuilds rather than
 * serving rows that missed it.
 */
export function replaceCatalogProjection(input: {
  readonly version: number;
  readonly wantedRevision: string | null;
  readonly builtAt: string;
  readonly rows: readonly CatalogProjectionTitle[];
}): void {
  tx((database: DatabaseSync) => {
    database.exec("DELETE FROM catalog_titles");
    const insert = database.prepare(
      `INSERT INTO catalog_titles (catalog_key, media_type, subject_kind, subject_id, name, name_fold, subject_id_fold,
        status, tracking, priority, file_count, total_bytes, wanted_count, quality_labels_json,
        metadata_state, year, last_added_at_ms, rank_recent, rank_title, rank_year, rank_priority, rank_size)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, epoch_ms(?), ?, ?, ?, ?, ?)`,
    );
    for (const row of input.rows) {
      insert.run(
        row.catalogKey,
        row.mediaType,
        row.subjectKind,
        row.subjectId,
        row.name,
        row.nameFold,
        row.subjectIdFold,
        row.status,
        row.tracking,
        row.priority,
        row.fileCount,
        row.totalBytes,
        row.wantedCount,
        JSON.stringify(row.qualityLabels),
        row.metadataState,
        row.year,
        row.lastAddedAt,
        row.rankRecent,
        row.rankTitle,
        row.rankYear,
        row.rankPriority,
        row.rankSize,
      );
    }
    database
      .prepare(
        "UPDATE catalog_state SET built_version = ?, wanted_revision = ?, built_at_ms = epoch_ms(?) WHERE singleton = 1",
      )
      .run(input.version, input.wantedRevision, input.builtAt);
  });
}

export interface CatalogProjectionQuery {
  readonly mediaType?: MediaType | undefined;
  readonly status?: CatalogStatus | undefined;
  readonly withFiles?: boolean | undefined;
  readonly tracking?: CatalogTracking | undefined;
  readonly catalogKey?: string | undefined;
  readonly text?: string | undefined;
  readonly sort: CatalogSort;
  readonly limit: number;
  readonly offset: number;
}

/**
 * One page of the read model. `name_fold` and `subject_id_fold` are folded by
 * JavaScript at rebuild time, so `instr` compares the same Unicode case
 * mapping the in-memory path uses; SQLite's `lower()` folds ASCII only.
 */
export function selectCatalogProjectionRows(query: CatalogProjectionQuery): {
  readonly rows: CatalogProjectionRow[];
  readonly total: number;
} {
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  if (query.withFiles) clauses.push("file_count > 0");
  if (query.mediaType !== undefined) {
    clauses.push("media_type = ?");
    params.push(query.mediaType);
  }
  if (query.status !== undefined) {
    clauses.push("status = ?");
    params.push(query.status);
  }
  if (query.tracking !== undefined) {
    clauses.push("tracking = ?");
    params.push(query.tracking);
  }
  if (query.catalogKey !== undefined) {
    clauses.push("catalog_key = ?");
    params.push(query.catalogKey);
  }
  const text = query.text?.trim().toLowerCase() ?? "";
  if (text.length > 0) {
    clauses.push("(instr(name_fold, ?) > 0 OR instr(subject_id_fold, ?) > 0)");
    params.push(text, text);
  }
  const where = clauses.length === 0 ? "" : `WHERE ${clauses.join(" AND ")}`;
  const rows = db()
    .prepare(
      `SELECT ${PROJECTION_COLUMNS} FROM catalog_titles ${where}
        ORDER BY ${projectionSortColumn(query.sort)}
        LIMIT ? OFFSET ?`,
    )
    .all(...params, query.limit, query.offset) as unknown as CatalogProjectionRow[];
  const total = db()
    .prepare(`SELECT COUNT(*) AS count FROM catalog_titles ${where}`)
    .get(...params) as unknown as { count: number };
  return { rows, total: Number(total.count) };
}

/** The card counts the page shows: every title of a media type, by status. */
export function selectCatalogProjectionCounts(
  mediaType?: MediaType,
): CatalogCounts {
  const rows = db()
    .prepare(
      `SELECT status, COUNT(*) AS count FROM catalog_titles
        WHERE (? IS NULL OR media_type = ?)
        GROUP BY status`,
    )
    .all(mediaType ?? null, mediaType ?? null) as unknown as {
    status: string;
    count: number;
  }[];
  const counts = {
    titles: 0,
    owned: 0,
    partial: 0,
    wanted: 0,
    missing: 0,
    never: 0,
  };
  for (const row of rows) {
    const status = statusFromRow(row.status);
    counts[status] = row.count;
    counts.titles += row.count;
  }
  return counts;
}
