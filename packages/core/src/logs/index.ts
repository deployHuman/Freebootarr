/**
 * Barrel for the diagnostic log.
 *
 * Not exported from `src/index.ts` here: the package barrel is a single file
 * shared by every workstream and is wired once, centrally.
 */

export * from "./types.js";
export * from "./source.js";
export * from "./redact.js";
export * from "./logger.js";
export * from "./sink-db.js";
export * from "./sink-file.js";
export * from "./query.js";
export * from "./root.js";
