import { db } from "../../db.js";
import type {
  SubjectMetadataRecord,
  SubjectPolicyRecord,
} from "../../library/catalog.js";
import {
  METADATA_COLUMNS,
  POLICY_COLUMNS,
  metadataFromRow,
  policyFromRow,
  type SubjectMetadataRow,
  type SubjectPolicyRow,
} from "./rows.js";

export const METADATA_REFRESH_RUN_STATE = {
  done: "done",
  failed: "failed",
  cancelled: "cancelled",
} as const;
export type MetadataRefreshRunState =
  (typeof METADATA_REFRESH_RUN_STATE)[keyof typeof METADATA_REFRESH_RUN_STATE];

export interface MetadataRefreshRunRecord {
  readonly id: string;
  readonly state: MetadataRefreshRunState;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly scope: Readonly<Record<string, unknown>>;
  readonly counts: Readonly<Record<string, number>>;
  readonly report: Readonly<Record<string, unknown>>;
  readonly reason: string | null;
}

/** A terminal refresh run. A dry run writes no row; an apply writes one. */
export function recordMetadataRefreshRun(input: MetadataRefreshRunRecord): void {
  db()
    .prepare(
      `INSERT INTO metadata_refresh_runs
         (id, state, started_at_ms, finished_at_ms, scope_json, counts_json, report_json, reason)
       VALUES (?, ?, epoch_ms(?), epoch_ms(?), ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.state,
      input.startedAt,
      input.finishedAt,
      JSON.stringify(input.scope),
      JSON.stringify(input.counts),
      JSON.stringify(input.report),
      input.reason,
    );
}

/**
 * The metadata cache. A page needs the whole map to merge; a detail read names
 * one catalog key and gets one row, so the drawer no longer builds thousands of
 * record objects to show one.
 */
export function selectSubjectMetadata(catalogKey?: string): SubjectMetadataRecord[] {
  if (catalogKey !== undefined) {
    const record = selectSubjectMetadataByKey(catalogKey);
    return record === null ? [] : [record];
  }
  const rows = db()
    .prepare(`SELECT ${METADATA_COLUMNS} FROM subject_metadata ORDER BY updated_at_ms DESC, catalog_key`)
    .all() as unknown as SubjectMetadataRow[];
  return rows.map(metadataFromRow);
}

export function selectSubjectMetadataByKey(catalogKey: string): SubjectMetadataRecord | null {
  const row = db()
    .prepare(`SELECT ${METADATA_COLUMNS} FROM subject_metadata WHERE catalog_key = ?`)
    .get(catalogKey) as unknown as SubjectMetadataRow | undefined;
  return row === undefined ? null : metadataFromRow(row);
}

export function writeSubjectMetadata(record: SubjectMetadataRecord): SubjectMetadataRecord {
  db()
    .prepare(
      `INSERT INTO subject_metadata
         (catalog_key, media_type, subject_kind, subject_id, name, sort_name, year, overview,
          provider, provider_id, poster_ref_json, backdrop_ref_json, details_json,
          artwork_refs_json, local_nfo_path, local_art_json, provenance_json, state,
          fetched_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, epoch_ms(?), epoch_ms(?))
       ON CONFLICT (catalog_key) DO UPDATE SET
         media_type = excluded.media_type,
         subject_kind = excluded.subject_kind,
         subject_id = excluded.subject_id,
         name = excluded.name,
         sort_name = excluded.sort_name,
         year = excluded.year,
         overview = excluded.overview,
         provider = excluded.provider,
         provider_id = excluded.provider_id,
         poster_ref_json = excluded.poster_ref_json,
         backdrop_ref_json = excluded.backdrop_ref_json,
         details_json = excluded.details_json,
         artwork_refs_json = excluded.artwork_refs_json,
         local_nfo_path = excluded.local_nfo_path,
         local_art_json = excluded.local_art_json,
         provenance_json = excluded.provenance_json,
         state = excluded.state,
         fetched_at_ms = excluded.fetched_at_ms,
         updated_at_ms = excluded.updated_at_ms`,
    )
    .run(
      record.catalogKey,
      record.mediaType,
      record.subjectKind,
      record.subjectId,
      record.name,
      record.sortName,
      record.year,
      record.overview,
      record.provider,
      record.providerId,
      record.poster === null ? null : JSON.stringify(record.poster),
      record.backdrop === null ? null : JSON.stringify(record.backdrop),
      record.details === null ? "{}" : JSON.stringify(record.details),
      JSON.stringify(record.artwork),
      record.localNfoPath,
      JSON.stringify(record.localArt),
      JSON.stringify(record.provenance),
      record.state,
      record.fetchedAt,
      record.updatedAt,
    );
  return selectSubjectMetadataByKey(record.catalogKey) ?? record;
}

/**
 * The policies. A page needs every row; a detail read names one catalog key
 * and gets one, so a drawer or a policy toggle does not read the library's
 * policy set to decide about one title.
 */
export function selectSubjectPolicies(catalogKey?: string): SubjectPolicyRecord[] {
  if (catalogKey !== undefined) {
    const record = selectSubjectPolicy(catalogKey);
    return record === null ? [] : [record];
  }
  const rows = db()
    .prepare(`SELECT ${POLICY_COLUMNS} FROM subject_policies ORDER BY updated_at_ms DESC, catalog_key`)
    .all() as unknown as SubjectPolicyRow[];
  return rows.map(policyFromRow);
}

export function selectSubjectPolicy(catalogKey: string): SubjectPolicyRecord | null {
  const row = db()
    .prepare(`SELECT ${POLICY_COLUMNS} FROM subject_policies WHERE catalog_key = ?`)
    .get(catalogKey) as unknown as SubjectPolicyRow | undefined;
  return row === undefined ? null : policyFromRow(row);
}

export function writeSubjectPolicy(record: SubjectPolicyRecord): SubjectPolicyRecord {
  db()
    .prepare(
      `INSERT INTO subject_policies
         (catalog_key, media_type, subject_kind, subject_id, tracking, favourite, priority,
          origin, reason, created_at_ms, updated_at_ms, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, epoch_ms(?), epoch_ms(?), ?)
       ON CONFLICT (catalog_key) DO UPDATE SET
         tracking = excluded.tracking,
         favourite = excluded.favourite,
         priority = excluded.priority,
         origin = excluded.origin,
         reason = excluded.reason,
         updated_at_ms = excluded.updated_at_ms,
         updated_by = excluded.updated_by`,
    )
    .run(
      record.catalogKey,
      record.mediaType,
      record.subjectKind,
      record.subjectId,
      record.tracking,
      record.favourite ? 1 : 0,
      record.priority,
      record.origin,
      record.reason,
      record.createdAt,
      record.updatedAt,
      record.updatedBy,
    );
  return selectSubjectPolicy(record.catalogKey) ?? record;
}
