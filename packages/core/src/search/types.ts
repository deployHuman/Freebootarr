/**
 * Shapes for one search across every supplied indexer.
 *
 * This module is a fan-out and a merge, not a decider: it never ranks, never
 * scores and never resolves a link. Its output is the candidate list
 * `decide/rank.ts` consumes plus the per-indexer receipts that let a decision
 * say who answered, who refused and why. Ranking therefore stays in one place.
 *
 * The merged candidate keeps the union of its sources, so "3 of 5 indexers had
 * this" is a fact the record can store rather than a number it has to guess.
 */

import type { Indexer, IndexerErrorKind, Release } from "../indexers/index.js";
import type { Logger } from "../logs/logger.js";

export const SEARCH_OUTCOME_STATUSES = ["ok", "refused", "timeout", "failed"] as const;
export type SearchOutcomeStatus = (typeof SEARCH_OUTCOME_STATUSES)[number];

/** One indexer's answer, or the reason there is no answer. */
export interface IndexerSearchOutcome {
  readonly indexerId: string;
  readonly indexerName: string;
  readonly status: SearchOutcomeStatus;
  /**
   * What the adapter answered with; zero when it refused, failed or timed out.
   * Not the number that reached the merge — see `droppedCount`.
   */
  readonly releaseCount: number;
  /**
   * How many of `releaseCount` were past the merge cap and did not reach it.
   *
   * Present and null when nothing was dropped, so a consumer cannot confuse
   * "not supplied" with "nothing dropped" — always sent, and always the answer.
   */
  readonly droppedCount: number | null;
  readonly durationMs: number;
  /** The `IndexerError` kind when the indexer threw; null for timeout. */
  readonly errorKind: IndexerErrorKind | null;
  /** Why there is no answer, or which bound cut it short. Never a URL. */
  readonly error: string | null;
}

export const CANDIDATE_KEY_TIERS = ["info-hash", "fingerprint", "guid"] as const;
/**
 * The tier that produced a candidate's identity, strongest first.
 *
 * `guid` is deliberately last: a guid is unique inside its own indexer, not
 * across indexers, so it can only collapse a repeat from one site.
 */
export type CandidateKeyTier = (typeof CANDIDATE_KEY_TIERS)[number];

export interface CandidateKey {
  readonly tier: CandidateKeyTier;
  /** The normalised hash, the fingerprint string, or `<indexerId>:<guid>`. */
  readonly value: string;
}

/** One indexer's copy of a candidate, as evidence it offered it. */
export interface CandidateOffering {
  readonly indexerId: string;
  readonly indexerName: string;
  readonly guid: string;
  readonly seeders: number | null;
  readonly sizeBytes: number | null;
  readonly publishedAt: string | null;
}

/**
 * The copy whose fields the merged release carries.
 *
 * `resolve` is a method on one indexer, so a caller that wants the bytes must
 * call it on this indexer with this release's `downloadUrl`. Nothing else in
 * the candidate is guaranteed to be resolvable.
 */
export interface CandidateOrigin {
  readonly indexerId: string;
  readonly release: Release;
}

export interface SearchCandidate {
  /** `<indexerId>:<guid>` of the origin copy; unique and stable across runs. */
  readonly id: string;
  /** Which identity tier merged the copies, for an explainable record. */
  readonly key: CandidateKey;
  /** The release with merged fields; `id` is qualified by its origin indexer. */
  readonly release: Release;
  readonly origin: CandidateOrigin;
  /** Every indexer that offered it, sorted by indexer id then guid. */
  readonly sources: readonly CandidateOffering[];
  /** `sources.length`, so a decision can record "3 of 5 indexers had this". */
  readonly indexerCount: number;
}

export interface SearchAllResult {
  /** Arrival-independent order: sorted by candidate id, never by who replied first. */
  readonly candidates: readonly SearchCandidate[];
  /** One entry per supplied indexer, sorted by indexer id. */
  readonly outcomes: readonly IndexerSearchOutcome[];
  /** True when the overall deadline cut the call short, so the list may be incomplete. */
  readonly deadlineExceeded: boolean;
}

/**
 * Injected time, so a test can advance a deadline without waiting for one.
 *
 * The module cannot cancel an `Indexer.search` the port does not let it abort;
 * it can stop waiting, which is what a deadline needs to do.
 */
export interface SearchClock {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/**
 * Every field is optional only because each falls back to `CONFIG.search.*`.
 * A caller that wants different bounds passes them; the module owns none.
 */
export interface SearchAllOptions {
  readonly concurrency?: number;
  readonly perIndexerTimeoutMs?: number;
  readonly deadlineMs?: number;
  /** Releases one indexer may contribute; the rest are dropped and reported. */
  readonly maxReleasesPerIndexer?: number;
  readonly clock?: SearchClock;
  /** Defaults to `loggerFor("search")`; tests inject a recorder. */
  readonly logger?: Logger;
}

/** The part of an indexer a merged candidate needs to name its sources. */
export type IndexerIdentity = Pick<Indexer, "id" | "name">;
