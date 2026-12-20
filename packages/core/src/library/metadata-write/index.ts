/**
 * Public surface of the library metadata writer.
 *
 * The units live in this folder by responsibility: type/error vocabulary,
 * filesystem primitives, target inspection, artwork and cast resolution,
 * planning, the single-artifact path, the run loop and undo. Callers import
 * the top-level `metadata-write.js` barrel, not these files directly.
 */

export {
  METADATA_WRITE_ACTION,
  METADATA_WRITE_ERROR_CODE,
  METADATA_WRITE_KINDS,
  METADATA_WRITE_OUTCOME,
  METADATA_WRITE_REFUSALS,
  METADATA_WRITE_UNDO_OUTCOME,
  MetadataWriteError,
  type MetadataArtifactWriteInput,
  type MetadataArtifactWriteResult,
  type MetadataWriteAction,
  type MetadataWriteCachedArtwork,
  type MetadataWriteDeps,
  type MetadataWriteErrorCode,
  type MetadataWriteItem,
  type MetadataWriteKind,
  type MetadataWriteOptions,
  type MetadataWriteOutcome,
  type MetadataWriteRefusalCode,
  type MetadataWriteReport,
  type MetadataWriteUndoOutcome,
  type MetadataWriteUndoReport,
  type MetadataWriteUndoStep,
} from "./types.js";
export { writeMetadataArtifact } from "./artifact.js";
export { writeLibraryMetadata } from "./run.js";
export { undoLibraryMetadataWrite } from "./undo.js";
