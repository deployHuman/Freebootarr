/**
 * Ranking and upgrading over candidates the engine has already rated.
 *
 * The two are separate questions: ranking orders one cycle's survivors, upgrading
 * compares one survivor against what is on disk. Both answer with a comparator
 * step, so a grab and a replacement can be explained after the fact.
 */

export * from "./types.js";
export * from "./rank.js";
export * from "./upgrade.js";
