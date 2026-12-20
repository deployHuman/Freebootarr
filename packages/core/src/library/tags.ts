/**
 * What a media file says about itself, read without decoding audio.
 *
 * This barrel keeps the tag reader's public surface in one place; the
 * container parsers, the shared field vocabulary and the artwork extraction
 * live under `./tags/`.
 */

export {
  FLAC_BLOCK_LAST,
  FLAC_BLOCK_TYPE,
  FLAC_HEADER_BYTES,
  FLAC_STREAMINFO_BYTES,
  FLAC_STREAMINFO_TYPE,
  FLAC_VORBIS_COMMENT_TYPE,
  ID3_FRAME_HEADER_BYTES,
  ID3_HEADER_BYTES,
  MAX_ARTWORK_BYTES,
  MAX_METADATA_BYTES,
  type AudioTags,
  type EmbeddedArtwork,
  type EmbeddedTags,
  type TagRefusal,
  type TagRefusalCallback,
  type VorbisComment,
} from "./tags/types.js";

export { decodeId3Unsynchronisation } from "./tags/id3.js";
export { readVorbisComment } from "./tags/flac.js";
export { readEmbeddedArtwork } from "./tags/artwork.js";
export { musicBrainzIds, readEmbeddedTags, tagReaderSupports } from "./tags/read.js";
