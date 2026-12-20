/**
 * Reading a running *arr app and turning it into a preview, then a plan.
 *
 * The public surface is the reader, the key lookup, the pure planner and the
 * apply port. Internal helpers stay out of the barrel so the server composes
 * these functions rather than reaching into the module's private details.
 */

export * from "./types.js";
export * from "./sources.js";
export * from "./target.js";
export * from "./read.js";
export * from "./key.js";
export * from "./paths.js";
export * from "./plan.js";
export * from "./apply.js";
