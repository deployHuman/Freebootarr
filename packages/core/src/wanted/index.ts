/**
 * Public surface of the wanted / discovery engine.
 *
 * A domain is the unit of extension; the run order, the record and the gates
 * are shared. Sources and ownership are injectable ports, which is what keeps
 * the engine offline-testable.
 */

export * from "./types.js";
export * from "./registry.js";
export * from "./store.js";
export * from "./limits.js";
export * from "./scorers.js";
export * from "./engine.js";
export { latestMusicRecommendations } from "./recommendations.js";
export * from "./domains/index.js";
export * from "./sources/index.js";
export { ACQUIRE_OUTCOME } from "./acquire-types.js";
export * from "./acquire.js";
export * from "./rating.js";
export * from "./status.js";
export * from "./release.js";
export * from "./manual-grab.js";
export * from "./outside-match.js";
