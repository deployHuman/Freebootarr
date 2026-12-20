/**
 * The shape shared by every language block in the storage-name vocabulary.
 *
 * One alias keeps the three `languages-*.ts` shards and the assembled table
 * typed against the same contract.
 */
import type { StoragePurpose } from "../types.js";

/** One language's tokens for each purpose, reviewed block by block. */
export type LanguageTable = Readonly<Record<string, Readonly<Record<StoragePurpose, readonly string[]>>>>;
