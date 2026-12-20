/**
 * The Sonarr/Radarr v3 compatibility surface.
 *
 * `capabilities.ts` says what is answered and why the rest is not,
 * `projection.ts` turns our record into the v3 shapes, and `types.ts` holds
 * those shapes. The HTTP layer lives in `packages/server/src/compat.ts`.
 */

export * from "./types.js";
export * from "./capabilities.js";
export * from "./projection.js";
