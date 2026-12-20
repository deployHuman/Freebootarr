/**
 * The filesystem facts a client cannot guess: what this process can reach, and
 * whether a write there would survive the container. See `roots.ts`.
 *
 * `identity.ts` is how those facts become a sentence — one home for the wording
 * of a permission refusal, shared by the setup preflight and organise.
 */
export * from "./roots.js";
export * from "./identity.js";
export * from "./lstat.js";
