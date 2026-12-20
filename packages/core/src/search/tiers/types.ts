/**
 * Ordered media search tiers: the shapes shared by the planner, the runner
 * and the response routes.
 *
 * A tier is a group of sites queried together through the normal fan-out.
 * Tiers are walked top to bottom; the first tier that returns a merged
 * candidate wins and later tiers are never asked. Status and skip reasons are
 * named constants so callers and clients switch on one vocabulary instead of
 * repeating string literals.
 */

import type { MediaType } from "../../domain.js";
import type { Indexer } from "../../indexers/index.js";
import type { IndexerSearchOutcome, SearchCandidate } from "../types.js";

export const SEARCH_TIER_STATUS = {
  answered: "answered",
  empty: "empty",
  notReached: "not-reached",
  deadline: "deadline",
} as const;
export type SearchTierStatus = (typeof SEARCH_TIER_STATUS)[keyof typeof SEARCH_TIER_STATUS];

export const SEARCH_SKIP_REASONS = {
  /** The site is in no configured tier (the tier list is the allow-list). */
  notInTiers: "not-in-tiers",
  /** A lower tier was not asked because an earlier tier answered. */
  laterTierNotReached: "later-tier-not-reached",
  /** A lower tier was not asked because the shared deadline was spent. */
  deadlineExceeded: "deadline-exceeded",
} as const;
export type SearchSkipReason = (typeof SEARCH_SKIP_REASONS)[keyof typeof SEARCH_SKIP_REASONS];

/** One indexer's outcome, stamped with the 1-based tier that asked it. */
export interface TierIndexerOutcome extends IndexerSearchOutcome {
  readonly tier: number;
}

/** What one planned tier did during the run. */
export interface SearchTierResult {
  readonly tier: number;
  readonly status: SearchTierStatus;
  /** Site ids the tier planned to ask; configured ids, or an implicit tier's adapters. */
  readonly indexerIds: readonly string[];
  readonly candidateCount: number;
  /** For a not-reached tier: the earlier tier that answered. Otherwise null. */
  readonly answeredByTier: number | null;
}

/** An enabled site that was not asked, with the reason and its tier context. */
export interface SearchSkippedSite {
  readonly indexerId: string;
  readonly indexerName: string;
  readonly reason: SearchSkipReason;
  /** The setting that ordered the search; null for an unordered text search. */
  readonly setting: string | null;
  /** 1-based tier the site belongs to; null when it is in no configured tier. */
  readonly tier: number | null;
}

/** The whole tier decision attached to a search result. */
export interface SearchRoutingReport {
  readonly mediaType: MediaType | null;
  readonly setting: string | null;
  /** True when a media type's configured tiers shaped the search. */
  readonly configured: boolean;
  readonly tiers: readonly SearchTierResult[];
  /** Configured ids that matched no known site. */
  readonly unmatched: readonly string[];
  readonly skipped: readonly SearchSkippedSite[];
}

export interface TierSearchResult {
  readonly candidates: readonly SearchCandidate[];
  readonly outcomes: readonly TierIndexerOutcome[];
  readonly deadlineExceeded: boolean;
  readonly routing: SearchRoutingReport;
}

/** A planned tier before execution: configured ids and the adapters they resolve to. */
export interface PlannedTier<T extends Pick<Indexer, "id" | "name"> = Indexer> {
  readonly tier: number;
  readonly siteIds: readonly string[];
  readonly indexers: readonly T[];
  /** Configured ids in this tier that matched no known site. */
  readonly unmatched: readonly string[];
}

/** The routing plan a typed request can execute; a text request gets one implicit tier. */
export interface SiteTierPlan<T extends Pick<Indexer, "id" | "name"> = Indexer> {
  readonly mediaType: MediaType | null;
  readonly setting: string | null;
  readonly configured: boolean;
  readonly tiers: readonly PlannedTier<T>[];
  /** Enabled adapters in no configured tier: never asked for this media type. */
  readonly excluded: readonly SearchSkippedSite[];
  readonly unmatched: readonly string[];
}
