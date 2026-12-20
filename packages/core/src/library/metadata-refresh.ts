/**
 * The metadata refresh: local evidence first, the provider only as a fallback.
 *
 * A refresh is a bounded, recorded walk over titles. For each title it reads
 * the NFO and sidecar art beside a representative file, then asks the screen
 * provider only when the local answer is incomplete. Local facts win; an online
 * answer fills a gap. A fuzzy or multiple match becomes a pending review
 * candidate instead of an accepted identity.
 *
 * This module writes the metadata cache, never an NFO, an image or a media
 * file. A dry run writes nothing; the report says what an apply would do.
 *
 * The fact and evidence helpers live in `metadata-refresh-facts.ts`; the review
 * queue re-search lives in `metadata-refresh-research.ts`. Both are re-exported
 * here where they were public. The pipeline stages live under `metadata-refresh/`:
 * subjects and planning, local reading, provider lookup, merge, write and report.
 */

/** The event appended when a metadata refresh run completes. */
export { LIBRARY_METADATA_REFRESHED_EVENT } from "./metadata-refresh/report.js";

export type { MetadataRefreshSubject } from "./metadata-refresh-facts.js";
export {
  researchMetadataCandidates,
  type MetadataResearchDeps,
  type MetadataResearchOptions,
  type MetadataResearchResult,
} from "./metadata-refresh-research.js";
export type {
  MetadataRefreshDeps,
  MetadataRefreshItem,
  MetadataRefreshLocalReaders,
  MetadataRefreshOptions,
  MetadataRefreshProgress,
  MetadataRefreshReport,
  MetadataRefreshSource,
} from "./metadata-refresh/types.js";
export { refreshMetadata } from "./metadata-refresh/run.js";
export { refreshSubjectOf, refreshSubjectsFromGroups } from "./metadata-refresh/subjects.js";
