import { CONFIG } from "../../config/index.js";
import { db } from "../../db.js";
import { MEDIA_EXTENSIONS } from "../../import/guard.js";
import { sqlPlaceholders } from "../chunks.js";
import type { MediaType } from "../../domain.js";
import {
  catalogKeyOf,
  type CatalogGroup,
  type SubjectMetadataRecord,
  type SubjectPolicyRecord,
} from "../../library/catalog.js";
import { mediaTypeOf } from "./parse.js";
import {
  METADATA_COLUMNS,
  POLICY_COLUMNS,
  metadataFromRow,
  policyFromRow,
  type CatalogGroupRow,
  type SubjectMetadataRow,
  type SubjectPolicyRow,
} from "./rows.js";

/**
 * One row per subject, not per file. `quality_labels` is the distinct set the
 * file rows carry; a title's filter is a set, not a second table.
 *
 * This aggregates the **whole** library when no key is given, and `node:sqlite`
 * is synchronous, so every catalog page used to pay for it on the event loop.
 * Measured on a 34 902-file library: 55–67 ms. The index it leans on is
 * `idx_library_subject`, and the `GROUP BY` columns are exactly its leading
 * columns for that reason.
 *
 * The indexed catalog key groups episodes under their exact series identity.
 */
export function selectCatalogGroups(
  mediaType?: MediaType,
  catalogKey?: string,
): CatalogGroup[] {
  const clauses: string[] = [];
  const params: string[] = [];
  if (mediaType !== undefined) {
    clauses.push("media_type = ?");
    params.push(mediaType);
  }
  if (catalogKey !== undefined) {
    clauses.push("catalog_key = ?");
    params.push(catalogKey);
  }
  // Sidecars (NFO, artwork, subtitles) stay in the file ledger for provenance,
  // but a title's count and size are its media files.
  clauses.push(`(${MEDIA_EXTENSIONS.map(() => "lower(path) LIKE ?").join(" OR ")})`);
  params.push(...MEDIA_EXTENSIONS.map((extension) => `%${extension}`));
  const where = `WHERE ${clauses.join(" AND ")}`;
  const rows = db()
    .prepare(
      `SELECT media_type, subject_kind, subject_id,
              MAX(subject_name) AS subject_name,
              COUNT(*) AS file_count,
              COALESCE(SUM(size_bytes), 0) AS total_bytes,
              GROUP_CONCAT(DISTINCT json_extract(quality_json, '$.label')) AS quality_labels,
              MIN(recorded_at) AS first_added_at,
              MAX(recorded_at) AS last_added_at
         FROM library_entries
        ${where}
        GROUP BY media_type, subject_kind, subject_id
        ORDER BY last_added_at DESC, subject_name`,
    )
    .all(...params) as unknown as CatalogGroupRow[];
  return rows.map((row) => ({
    mediaType: mediaTypeOf(row.media_type),
    subjectKind: row.subject_kind,
    subjectId: row.subject_id,
    subjectName: row.subject_name,
    fileCount: row.file_count,
    totalBytes: row.total_bytes,
    qualityLabels:
      row.quality_labels === null
        ? []
        : row.quality_labels
            .split(",")
            .map((label) => label.trim())
            .filter((label) => label.length > 0),
    firstAddedAt: row.first_added_at,
    lastAddedAt: row.last_added_at,
  }));
}

/**
 * The display rows a page needs, for its own keys only. The projection carries
 * no overview or art: loading them here keeps the read model narrow.
 */
export function selectSubjectMetadataByKeys(catalogKeys: readonly string[]): SubjectMetadataRecord[] {
  if (catalogKeys.length === 0) return [];
  const placeholders = sqlPlaceholders(catalogKeys.length);
  const rows = db()
    .prepare(`SELECT ${METADATA_COLUMNS} FROM subject_metadata WHERE catalog_key IN (${placeholders})`)
    .all(...catalogKeys) as unknown as SubjectMetadataRow[];
  return rows.map(metadataFromRow);
}

/** One row's artwork columns, without the prose the cache never reads. */
export interface SubjectArtworkRow {
  readonly catalogKey: string;
  readonly posterRefJson: string | null;
  readonly backdropRefJson: string | null;
}

/**
 * The artwork references the catalog holds, newest metadata first.
 *
 * The cache needs only these three columns: a full `SubjectMetadataRecord`
 * carries an overview and an artwork array, and reading a hundred thousand of
 * those to learn which images exist is the memory cost this column list exists
 * to avoid. Both columns null is not a row the caller can use, so it is not
 * returned.
 */
export function selectSubjectArtworkRefs(options: {
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
} = {}): SubjectArtworkRow[] {
  const limit = Math.max(Math.trunc(options.limit ?? 500), 1);
  const offset = Math.max(Math.trunc(options.offset ?? 0), 0);
  const rows = db()
    .prepare(
      `SELECT catalog_key, poster_ref_json, backdrop_ref_json
         FROM subject_metadata
        WHERE poster_ref_json IS NOT NULL OR backdrop_ref_json IS NOT NULL
        ORDER BY updated_at_ms DESC, catalog_key
        LIMIT ? OFFSET ?`,
    )
    .all(limit, offset) as unknown as {
    catalog_key: string;
    poster_ref_json: string | null;
    backdrop_ref_json: string | null;
  }[];
  return rows.map((row) => ({
    catalogKey: row.catalog_key,
    posterRefJson: row.poster_ref_json,
    backdropRefJson: row.backdrop_ref_json,
  }));
}

export function selectSubjectPoliciesByKeys(catalogKeys: readonly string[]): SubjectPolicyRecord[] {
  if (catalogKeys.length === 0) return [];
  const placeholders = sqlPlaceholders(catalogKeys.length);
  const rows = db()
    .prepare(`SELECT ${POLICY_COLUMNS} FROM subject_policies WHERE catalog_key IN (${placeholders})`)
    .all(...catalogKeys) as unknown as SubjectPolicyRow[];
  return rows.map(policyFromRow);
}

/**
 * A small set of files that identify one subject. Metadata refresh needs a
 * representative path, not the whole ledger; the detail route gets its own
 * paged list.
 */
export function selectLibraryFilePaths(input: {
  readonly mediaType: MediaType;
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}): string[] {
  const limit = input.limit ?? CONFIG.library.metadataFilesPerSubject.default;
  const offset = Math.max(0, Math.trunc(input.offset ?? 0));
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError("limit must be a positive integer");
  }
  const rows =
    input.mediaType === "tv"
      ? (db()
          .prepare(
            `SELECT path FROM library_entries
              WHERE catalog_key = ?
              ORDER BY id DESC LIMIT ? OFFSET ?`,
          )
          .all(
            catalogKeyOf("tv", input.subjectKind, input.subjectId),
            limit,
            offset,
          ) as unknown as { path: string }[])
      : (db()
          .prepare(
            `SELECT path FROM library_entries
              WHERE media_type = ? AND subject_kind = ? AND subject_id = ?
              ORDER BY id DESC LIMIT ? OFFSET ?`,
          )
          .all(
            input.mediaType,
            input.subjectKind,
            input.subjectId,
            limit,
            offset,
          ) as unknown as { path: string }[]);
  return rows.map((row) => row.path);
}
