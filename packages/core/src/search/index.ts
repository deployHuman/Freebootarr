/**
 * Multi-indexer search.
 *
 * `searchAll` is the only entry point: fan out, merge, and report every
 * indexer's outcome. It does not rank — `decide/rank.ts` remains the single
 * comparator — and it does not fetch a link, which stays behind `resolve`.
 */

export * from "./types.js";
export { searchAll } from "./search.js";
export * from "./tiers/index.js";
export {
  fingerprintOf,
  identityKeyOf,
  infoHashFromLink,
  infoHashOf,
  normaliseInfoHash,
} from "./identity.js";
export { mergeCandidates, type IndexerCopy } from "./merge.js";
export { searchResultRef } from "./ref.js";
