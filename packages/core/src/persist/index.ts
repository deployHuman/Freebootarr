/**
 * The persisted stores: grabs, send intents, imports, capability snapshots, the
 * event stream, the diagnostic-log read side, the record aggregates, the token
 * rows, the library placements, the decision rows and their ledger reads, and
 * the provider rows, the persisted provider blocks.
 *
 * Single-writer only: these open the same `db()` connection as the rest of the
 * kernel. A worker process gets an HTTP port, never this module.
 */

export * from "./auth.js";
export * from "./caps.js";
export * from "./dashboard.js";
export * from "./decisions.js";
export * from "./errors.js";
export * from "./storage-devices.js";
export * from "./grabs.js";
export * from "./imports.js";
export * from "./library.js";
export * from "./library-scan.js";
export * from "./metadata.js";
export * from "./compat.js";
export * from "./library-fingerprints.js";
export * from "./library-moves.js";
export * from "./library-tag-writes.js";
export * from "./library-metadata-writes.js";
export * from "./subtitles.js";
export * from "./recovery.js";
export * from "./logs-query.js";
export * from "./metrics.js";
export * from "./notifications.js";
export * from "./registry.js";
export * from "./integrations.js";
export * from "./provider-blocks.js";
export * from "./metadata-payload-cache.js";
export * from "./settings.js";
export * from "./stats.js";
export * from "./taste-candidates.js";
export * from "./wanted-acquire.js";
export * from "./outside-matches.js";
export * from "./music-enrichment.js";
export * from "./media-playlists.js";
