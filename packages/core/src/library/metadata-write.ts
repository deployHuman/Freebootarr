/**
 * Opt-in NFO and artwork writing into the library.
 *
 * The metadata cache stays read-only by default; this module is the deliberate
 * writer beside it. A preview touches nothing. An apply needs the
 * `library.write_metadata` switch and an explicit confirmation, backs up any
 * existing target byte-for-byte under `.held/metadata-write/`, journals the
 * planned target before the atomic rename, and can undo one run when the file
 * on disk still matches the hash this run wrote.
 *
 * The implementation is split by responsibility under `./metadata-write/`;
 * this file is the stable barrel. The pure NFO/JSON builders and cast naming
 * helpers live in `metadata-nfo.ts` and are re-exported here as before.
 */

export {
  ACTOR_IMAGE_DIRECTORY,
  buildEpisodeNfo,
  buildMetadataJson,
  buildMetadataNfo,
  castThumbUrl,
  mediaServerPath,
  planCastImages,
  type CastImagePlan,
  type MetadataNfoOptions,
  type MetadataWriteAlias,
} from "./metadata-nfo.js";
export * from "./metadata-write/index.js";
