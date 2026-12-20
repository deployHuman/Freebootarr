/**
 * Declarative indexer definitions: the data, the validator that admits it, the
 * path and transform rules it may use, the interpreter that turns it into an
 * `Indexer`, and the file store that keeps one document per definition.
 *
 * The boundary is stated in `types.ts` and enforced here: a definition supplies
 * site facts, the interpreter supplies every mechanism. Nothing in this directory
 * evaluates a string from a definition.
 */

export * from "./types.js";
export * from "./path.js";
export * from "./validate.js";
export * from "./store.js";
export * from "./adapter.js";
