/**
 * The catalog's statements: display cache, policies, review candidates and the
 * grouped placement read.
 *
 * This module is storage only. It never decides whether a title is owned, what
 * a policy means, or which candidate wins; those rules live in `library/`.
 * `library_entries` is read here only in aggregate, because the catalog never
 * needs one row per file.
 */

import type { MediaType } from "../../domain.js";
import type {
  CatalogMetadataState,
  CatalogStatus,
  CatalogTracking,
  MetadataCandidateRecord,
  SubjectMetadataRecord,
  SubjectPolicyRecord,
} from "../../library/catalog.js";
import {
  candidateSourceOf,
  candidateStateOf,
  metadataStateOf,
  mediaTypeOf,
  parseArtworkArray,
  parseArtworkEntries,
  parseArtworkJson,
  parseDetailsJson,
  parseEvidence,
  parseProvenance,
  trackingOf,
} from "./parse.js";

export interface SubjectMetadataRow {
  catalog_key: string;
  media_type: string;
  subject_kind: string;
  subject_id: string;
  name: string;
  sort_name: string | null;
  year: number | null;
  overview: string | null;
  provider: string | null;
  provider_id: string | null;
  poster_ref_json: string | null;
  backdrop_ref_json: string | null;
  details_json: string;
  artwork_refs_json: string;
  local_nfo_path: string | null;
  local_art_json: string;
  provenance_json: string;
  state: string;
  fetched_at: string | null;
  updated_at: string;
}

export interface SubjectPolicyRow {
  catalog_key: string;
  media_type: string;
  subject_kind: string;
  subject_id: string;
  tracking: string;
  favourite: number;
  priority: number;
  origin: string;
  reason: string | null;
  created_at: string;
  updated_at: string;
  updated_by: string | null;
}

export interface MetadataCandidateRow {
  id: number;
  catalog_key: string;
  media_type: string;
  subject_name: string;
  provider: string;
  provider_id: string;
  kind: string;
  name: string;
  original_title: string | null;
  overview: string | null;
  poster_path: string | null;
  year: number | null;
  score: number | null;
  source: string;
  evidence_json: string;
  state: string;
  created_at: string;
  decided_at: string | null;
  decided_by: string | null;
  reason: string | null;
}

export interface CatalogGroupRow {
  media_type: string;
  subject_kind: string;
  subject_id: string;
  subject_name: string;
  file_count: number;
  total_bytes: number;
  quality_labels: string | null;
  first_added_at: string | null;
  last_added_at: string | null;
}

/** One row of the catalog read model: the narrow inputs a page filters and sorts by. */
export interface CatalogProjectionRow {
  catalog_key: string;
  media_type: string;
  subject_kind: string;
  subject_id: string;
  name: string;
  name_fold: string;
  subject_id_fold: string;
  status: string;
  tracking: string;
  priority: number;
  file_count: number;
  total_bytes: number;
  wanted_count: number;
  quality_labels_json: string;
  metadata_state: string;
  year: number | null;
  last_added_at: string | null;
  rank_recent: number;
  rank_title: number;
  rank_year: number;
  rank_priority: number;
  rank_size: number;
}

/** The projection as `buildCatalog` produced it, ready for the table. */
export interface CatalogProjectionTitle {
  readonly catalogKey: string;
  readonly mediaType: MediaType;
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly name: string;
  readonly nameFold: string;
  readonly subjectIdFold: string;
  readonly status: CatalogStatus;
  readonly tracking: CatalogTracking;
  readonly priority: number;
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly wantedCount: number;
  /** The exact sorted array `buildCatalog` produced; written once per rebuild. */
  readonly qualityLabels: readonly string[];
  readonly metadataState: CatalogMetadataState;
  readonly year: number | null;
  readonly lastAddedAt: string | null;
  /** Position in the exact `compareCatalogTitles` order for each sort. */
  readonly rankRecent: number;
  readonly rankTitle: number;
  readonly rankYear: number;
  readonly rankPriority: number;
  readonly rankSize: number;
}

export const METADATA_COLUMNS =
  "catalog_key, media_type, subject_kind, subject_id, name, sort_name, year, overview, " +
  "provider, provider_id, poster_ref_json, backdrop_ref_json, details_json, artwork_refs_json, " +
  "local_nfo_path, local_art_json, provenance_json, state, fetched_at, updated_at";

export const POLICY_COLUMNS =
  "catalog_key, media_type, subject_kind, subject_id, tracking, favourite, priority, " +
  "origin, reason, created_at, updated_at, updated_by";

export const CANDIDATE_COLUMNS =
  "id, catalog_key, media_type, subject_name, provider, provider_id, kind, name, " +
  "original_title, overview, poster_path, year, score, source, evidence_json, state, " +
  "created_at, decided_at, decided_by, reason";

export function metadataFromRow(row: SubjectMetadataRow): SubjectMetadataRecord {
  return {
    catalogKey: row.catalog_key,
    mediaType: mediaTypeOf(row.media_type),
    subjectKind: row.subject_kind,
    subjectId: row.subject_id,
    name: row.name,
    sortName: row.sort_name,
    year: row.year,
    overview: row.overview,
    provider: row.provider,
    providerId: row.provider_id,
    poster: parseArtworkJson(row.poster_ref_json),
    backdrop: parseArtworkJson(row.backdrop_ref_json),
    details: parseDetailsJson(row.details_json),
    artwork: parseArtworkEntries(row.artwork_refs_json),
    localNfoPath: row.local_nfo_path,
    localArt: parseArtworkArray(row.local_art_json),
    provenance: parseProvenance(row.provenance_json),
    state: metadataStateOf(row.state),
    fetchedAt: row.fetched_at,
    updatedAt: row.updated_at,
  };
}

export function policyFromRow(row: SubjectPolicyRow): SubjectPolicyRecord {
  return {
    catalogKey: row.catalog_key,
    mediaType: mediaTypeOf(row.media_type),
    subjectKind: row.subject_kind,
    subjectId: row.subject_id,
    tracking: trackingOf(row.tracking),
    favourite: row.favourite === 1,
    priority: row.priority,
    origin: row.origin as SubjectPolicyRecord["origin"],
    reason: row.reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
  };
}

export function candidateFromRow(row: MetadataCandidateRow): MetadataCandidateRecord {
  return {
    id: row.id,
    catalogKey: row.catalog_key,
    mediaType: mediaTypeOf(row.media_type),
    subjectName: row.subject_name,
    provider: row.provider,
    providerId: row.provider_id,
    kind: row.kind,
    name: row.name,
    originalTitle: row.original_title,
    overview: row.overview,
    posterPath: row.poster_path,
    year: row.year,
    score: row.score,
    source: candidateSourceOf(row.source),
    evidence: parseEvidence(row.evidence_json),
    state: candidateStateOf(row.state),
    createdAt: row.created_at,
    decidedAt: row.decided_at,
    decidedBy: row.decided_by,
    reason: row.reason,
  };
}
