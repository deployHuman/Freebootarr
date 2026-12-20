/**
 * What the library records, in the words a caller reads.
 *
 * The subject identity is the decision's, not a second one: a library row names
 * the release/album, the movie's subject id or the series-episode key exactly
 * as the decision that approved the placement named it. Keeping a copy of
 * "season" and "episode" here would be a second place to keep them correct, and
 * the decision is immutable, so the copy cannot be fresher than its source.
 *
 * `placedHow` is evidence rather than a preference: the importer reports the
 * mechanism it actually ran, and it answers whether the library file shares an
 * inode with the download still seeding it.
 */

import type { DecisionQuality } from "../decisions.js";
import type { MediaType } from "../domain.js";
import type { PlacementResult } from "../import/types.js";

export const LIBRARY_ORIGINS = ["import", "adopted", "organised"] as const;
export type LibraryOrigin = (typeof LIBRARY_ORIGINS)[number];

export interface LibraryEntry {
  readonly id: number;
  /** When this row was written. */
  readonly recordedAt: string;
  /** When the decision that produced it was made; null for an adopted row. */
  readonly decidedAt: string | null;
  readonly decisionId: number | null;
  /** Where the row came from: an import, an adoption or the organiser. */
  readonly origin: LibraryOrigin;
  readonly mediaType: MediaType;
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly subjectName: string;
  /** Absolute path of the file the row describes. */
  readonly path: string;
  readonly sizeBytes: number;
  readonly placedHow: PlacementResult["how"] | "adopted";
  /** The rater's placement; null when the file could not be rated. */
  readonly quality: DecisionQuality | null;
  /** Pre-weight components copied from the decision or the adoption rater. */
  readonly components: Readonly<Record<string, number>> | null;
  /** The release revision the row could prove, when it could prove one. */
  readonly revision: { readonly version: number; readonly proper: boolean } | null;
  /** When the organiser last moved this row; null while it never did. */
  readonly updatedAt: string | null;
}

/**
 * The filters the dashboard actually offers: which media type, a text match on
 * the subject or the path, and the quality label. Nothing else is exposed,
 * because an unused filter is a maintenance cost with no reader.
 */
export interface LibraryQuery {
  mediaType?: MediaType | undefined;
  /** Case-insensitive substring of the subject name, subject id or path. */
  text?: string | undefined;
  /** Exact, case-insensitive match on the decision's quality label. */
  quality?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface LibraryPage {
  readonly entries: LibraryEntry[];
  /** The limit actually applied, so a caller can page without guessing it. */
  readonly limit: number;
  readonly offset: number;
}

export interface LibraryQualityCount {
  readonly label: string;
  readonly count: number;
}

/** A type alias, not an interface: the counts are a plain record a UI can index. */
export type LibraryStats = {
  readonly total: number;
  readonly byMediaType: Record<MediaType, number>;
  readonly byQuality: LibraryQualityCount[];
};

export interface LibraryRecordInput {
  readonly decisionId: number;
  /** The importer's own result, unchanged: path, mechanism and bytes. */
  readonly placements: readonly PlacementResult[];
  /** Defaults to now; exists so a test can pin the record. */
  readonly recordedAt?: string;
}

export interface LibraryRecording {
  readonly entry: LibraryEntry;
  /** False when the natural key already existed; `entry` is then the older row. */
  readonly created: boolean;
}
