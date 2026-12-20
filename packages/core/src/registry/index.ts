/**
 * The provider registry's public surface.
 *
 * Not exported from `src/index.ts` yet: the package barrel is a shared file
 * another workstream owns. The line to add there is
 *
 *     export * from "./registry/index.js";
 *
 * `packages/server/src/providers.ts` deliberately does not import this barrel;
 * it takes the registry as a structural port so the route module can be tested
 * with a stub and mounted with `ProviderService`.
 */

export * from "./types.js";
export * from "../secrets/index.js";
export * from "./paths.js";
export * from "./implementations.js";
export * from "./store.js";
export * from "./instantiate.js";
export * from "./connection.js";
export * from "./service.js";
export * from "./search.js";
