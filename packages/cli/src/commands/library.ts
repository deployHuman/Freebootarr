/**
 * Library: what we own, and the evidence that put it there.
 *
 * A library row is not a filesystem scan; it records a placement we made and the
 * decision that authorised it. So `show` takes the row id, not a path: asking
 * "why do I have this file" is the question the route exists to answer, and the
 * decision is part of the answer.
 *
 * Reads have no `--dry-run`; the catalog policy and review commands do, because
 * they can change what the next acquisition run pursues. The catalog is a title
 * projection over the same file rows, not a second inventory.
 *
 * The command definitions live in `library/` by group; this module is the
 * single import surface the registry reads.
 */

export { libraryListCommand, libraryShowCommand, libraryStatsCommand } from "./library/browse.js";
export { libraryImportCommand, libraryScanCommand, libraryScansCommand } from "./library/scan.js";
export {
  libraryAdoptCommand,
  libraryOrganiseCommand,
  libraryTagRepairCommand,
  libraryUndoCommand,
} from "./library/organise.js";
export {
  libraryCatalogCommand,
  libraryEpisodesCommand,
  libraryTitleCommand,
  libraryTrackCommand,
} from "./library/catalog.js";
export {
  libraryBackfillCommand,
  libraryReviewAcceptCommand,
  libraryReviewCommand,
  libraryReviewNeverCommand,
  libraryReviewRejectCommand,
  libraryReviewSearchCommand,
} from "./library/review.js";
export {
  libraryEnrichCommand,
  libraryMetadataCommand,
  libraryMetadataRefreshCommand,
  libraryMetadataUndoCommand,
  libraryMetadataWriteCommand,
} from "./library/metadata.js";
