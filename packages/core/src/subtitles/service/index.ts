/**
 * Public surface of the subtitle service.
 *
 * The units live in this folder by responsibility: public types, target
 * collection and catalog ids, provider orchestration, read-only lookup,
 * payload validation and filesystem primitives, the fetch/apply loop, undo and
 * run views. Callers import the top-level `service.js` barrel, not these files
 * directly.
 */

export {
  SUBTITLE_REFUSED_EVENT,
  SUBTITLE_SIDECAR_HOLD_DIRECTORY,
  SUBTITLE_WRITTEN_EVENT,
  type SubtitleFetchItem,
  type SubtitleFetchOptions,
  type SubtitleFetchOutcome,
  type SubtitleFetchReport,
  type SubtitleLookupReport,
  type SubtitleServiceOptions,
  type SubtitleTarget,
  type SubtitleUndoItem,
  type SubtitleUndoReport,
  type SubtitleWriteRecordQuery,
} from "./types.js";
export {
  collectSubtitleTargets,
  subtitleCatalogKeyOf,
  subtitleTargetFromCatalogKey,
} from "./targets.js";
export { lookupSubtitles } from "./lookup.js";
export { fetchSubtitles } from "./fetch.js";
export { undoSubtitleRun } from "./undo.js";
export { getSubtitleRunView, listSubtitleRunsView } from "./views.js";
