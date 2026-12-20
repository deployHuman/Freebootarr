/**
 * Public surface of the release-name parser.
 *
 * The parser is pure and offline: no network, no clock unless a reference date
 * is injected through `ParseContext.now`. Callers get a discriminated result;
 * a refusal is a real answer and should be recorded, not retried with a looser
 * grammar.
 */

export * from "./types.js";
export { parseReleaseName } from "./parse.js";
export { normaliseName, tokenise } from "./tokens.js";
