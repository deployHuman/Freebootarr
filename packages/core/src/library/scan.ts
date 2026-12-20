/**
 * The scan: read the roots, identify what is there, write the preview.
 *
 * The only writes are `library_scan*` rows. No media file is opened for writing,
 * no library row is created, and a cancel leaves the tree exactly as it was.
 * That is what makes a first look safe: the cheapest, reversible step comes
 * first, and adoption is a person's second act.
 *
 * A scan is bounded in four dimensions — files, depth, time and metadata
 * lookups — and every bound is reported when it fires. It is repeatable: the
 * same bytes at the same path produce the same item on a rescan, because the
 * row's identity is the filesystem's and its uniqueness is `(scan, path)`.
 *
 * This is the stable entry: the implementation lives in `./scan/` — discovery
 * (roots, validation), media items (extensions, identity, facts), batching,
 * refusal counts, execution and result assembly — and every public symbol is
 * re-exported here so callers keep one import path.
 */

export type { LibraryScanDeps } from "./scan/deps.js";
export { LibraryScanBusyError, LibraryScanRequestError } from "./scan/errors.js";
export {
  cancelLibraryScan,
  isScanActive,
  recoverInterruptedScans,
  runLibraryScan,
  startLibraryScan,
} from "./scan/lifecycle.js";
export {
  getLibraryScan,
  getLibraryScanPage,
  libraryScanCount,
  listLibraryScans,
  scanItemsById,
} from "./scan/read.js";
