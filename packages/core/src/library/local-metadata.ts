/**
 * Local-first metadata: what the files beside a media file already say.
 *
 * This reader is evidence, not a writer. It opens an NFO read-only and never
 * opens an image, so it cannot rewrite, copy or transcode anything the library
 * owns. Its output feeds the catalog merge, where a local fact wins over an
 * online provider and a conflict becomes a review candidate rather than an
 * overwrite.
 *
 * `LocalMetadataSource` also names `filename` and `embedded`, because the
 * catalog contract speaks them: the name grammar stays in `name-facts.ts` and
 * embedded tags stay in `tags.ts`. This module declares the vocabulary without
 * pretending to produce those two sources.
 *
 * A damaged NFO is a warning with the fields that could be read, never a thrown
 * failure: metadata is optional, and a title that still renders from the
 * filename is better than an empty card.
 */

export { LOCAL_NFO_MAX_BYTES, parseNfo } from "./local-metadata/nfo.js";
export type {
  BoundedTextFailure,
  BoundedTextResult,
  LocalArtworkKind,
  LocalArtworkRef,
  LocalMetadataOptions,
  LocalMetadataResult,
  LocalMetadataSource,
  LocalMusicMetadata,
  LocalNfoFacts,
  LocalProviderIds,
  LocalScreenMetadata,
} from "./local-metadata/types.js";
export { readBoundedTextFile } from "./local-metadata/bounded-read.js";
export {
  readEpisodeLocalMetadata,
  readMovieLocalMetadata,
  readSeriesLocalMetadata,
} from "./local-metadata/screen.js";
export { readMusicLocalMetadata } from "./local-metadata/music.js";
