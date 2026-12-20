/**
 * Subtitle lookup, ranking, writing and undo.
 *
 * The service is provider-agnostic: it resolves library files and provider ids,
 * asks every configured provider through the same port, ranks the normalized
 * candidates, and writes one chosen SRT sidecar when applied. A dry run never
 * calls `/download` and never touches disk. An apply backs up an existing
 * target under `.held/subtitles/`, writes atomically and journals the result.
 *
 * The implementation is split by responsibility under `./service/`; this file
 * is the stable barrel.
 */

export * from "./service/index.js";
