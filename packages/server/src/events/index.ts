/**
 * Server event HTTP surface: the SSE stream (`stream.ts`), stream tickets
 * (`ticket.ts`) and cleanup/prune routes (`cleanup.ts`).
 *
 * The event record shape and vocabulary live in `@freebootarr/core` (`events/`);
 * this folder only exposes them over HTTP.
 */

export * from "./stream.js";
export * from "./ticket.js";
export * from "./cleanup.js";
