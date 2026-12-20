/**
 * Walk a media type's tiers until one returns candidates.
 *
 * Each tier is one normal `searchAll` fan-out, so parallel querying, per-indexer
 * timeouts, merge and dedupe stay in one place. Tiers are sequential and share
 * one overall deadline: the remaining budget is passed into each call, so two
 * or three empty tiers cannot multiply the configured search time. A tier with
 * zero candidates falls through (including when its sites failed, refused or
 * timed out); the first tier with at least one merged candidate wins and every
 * later tier is reported as not reached. Lower tiers that are never asked, and
 * sites outside the configured list, come back as skipped receipts.
 */

import { CONFIG } from "../../config/index.js";
import type { Indexer, SearchRequest } from "../../indexers/index.js";
import { effectiveSettings, type Settings } from "../../settings.js";
import { SEARCH_SYSTEM_CLOCK, searchAll } from "../search.js";
import type { SearchAllOptions, SearchCandidate } from "../types.js";
import { planSiteTiers } from "./plan.js";
import {
  SEARCH_SKIP_REASONS,
  SEARCH_TIER_STATUS,
  type SearchRoutingReport,
  type SearchSkippedSite,
  type SearchTierResult,
  type SearchTierStatus,
  type TierIndexerOutcome,
  type TierSearchResult,
} from "./types.js";

export interface SearchTiersOptions extends SearchAllOptions {
  readonly settings?: Settings;
  /** Sites that exist even if their adapter could not be built. */
  readonly knownSiteIds?: readonly string[];
}

function requireDeadline(value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new TypeError("deadlineMs must be a positive integer");
  }
  return value;
}

/**
 * Run the media tier plan for one search request.
 *
 * The request's kind picks the media type; `text` has none and keeps one
 * implicit tier. Callers that need the plan without executing it (the RSS
 * sync's union of all tiers) use `planSiteTiers` directly.
 */
export async function searchTiers(
  indexers: readonly Indexer[],
  request: SearchRequest,
  options: SearchTiersOptions = {},
): Promise<TierSearchResult> {
  const mediaType = request.kind === "text" ? null : request.kind;
  const settings = options.settings ?? effectiveSettings();
  const plan = planSiteTiers(indexers, mediaType, settings, options.knownSiteIds);
  const clock = options.clock ?? SEARCH_SYSTEM_CLOCK;
  const deadlineMs = requireDeadline(options.deadlineMs ?? CONFIG.search.deadlineMs.default);
  const { settings: _settings, knownSiteIds: _knownSiteIds, ...searchOptions } = options;
  const startedAt = clock.now();

  const outcomes: TierIndexerOutcome[] = [];
  const statusByTier = new Map<number, SearchTierStatus>();
  const candidateCountByTier = new Map<number, number>();
  const queriedTiers = new Set<number>();
  let candidates: readonly SearchCandidate[] = [];
  let winnerTier: number | null = null;
  let deadlineHit = false;

  for (const planned of plan.tiers) {
    const remaining = deadlineMs - (clock.now() - startedAt);
    if (remaining <= 0) {
      deadlineHit = true;
      statusByTier.set(planned.tier, SEARCH_TIER_STATUS.deadline);
      continue;
    }

    if (planned.indexers.length === 0) {
      statusByTier.set(planned.tier, SEARCH_TIER_STATUS.empty);
      candidateCountByTier.set(planned.tier, 0);
      continue;
    }

    queriedTiers.add(planned.tier);
    const tierResult = await searchAll(planned.indexers, request, {
      ...searchOptions,
      clock,
      deadlineMs: Math.max(1, Math.floor(remaining)),
    });
    for (const outcome of tierResult.outcomes) {
      outcomes.push({ ...outcome, tier: planned.tier });
    }
    if (tierResult.deadlineExceeded) deadlineHit = true;

    if (tierResult.candidates.length > 0) {
      candidates = tierResult.candidates;
      winnerTier = planned.tier;
      statusByTier.set(planned.tier, SEARCH_TIER_STATUS.answered);
      candidateCountByTier.set(planned.tier, tierResult.candidates.length);
      break;
    }

    statusByTier.set(
      planned.tier,
      tierResult.deadlineExceeded ? SEARCH_TIER_STATUS.deadline : SEARCH_TIER_STATUS.empty,
    );
    candidateCountByTier.set(planned.tier, 0);
    if (tierResult.deadlineExceeded) break;
  }

  const tiers: SearchTierResult[] = plan.tiers.map((planned) => {
    const status =
      statusByTier.get(planned.tier) ??
      (winnerTier !== null ? SEARCH_TIER_STATUS.notReached : SEARCH_TIER_STATUS.deadline);
    return {
      tier: planned.tier,
      status,
      indexerIds: [...planned.siteIds],
      candidateCount: candidateCountByTier.get(planned.tier) ?? 0,
      answeredByTier:
        status === SEARCH_TIER_STATUS.notReached
          ? winnerTier
          : status === SEARCH_TIER_STATUS.answered
            ? planned.tier
            : null,
    };
  });

  const skipped: SearchSkippedSite[] = [...plan.excluded];
  for (const planned of plan.tiers) {
    if (queriedTiers.has(planned.tier)) continue;
    if (planned.indexers.length === 0) continue;
    const reason =
      winnerTier !== null
        ? SEARCH_SKIP_REASONS.laterTierNotReached
        : SEARCH_SKIP_REASONS.deadlineExceeded;
    for (const indexer of planned.indexers) {
      skipped.push({
        indexerId: indexer.id,
        indexerName: indexer.name,
        reason,
        setting: plan.setting,
        tier: planned.tier,
      });
    }
  }

  const routing: SearchRoutingReport = {
    mediaType: plan.mediaType,
    setting: plan.setting,
    configured: plan.configured,
    tiers,
    unmatched: [...plan.unmatched],
    skipped: skipped.sort((left, right) => {
      const leftTier = left.tier ?? Number.MAX_SAFE_INTEGER;
      const rightTier = right.tier ?? Number.MAX_SAFE_INTEGER;
      if (leftTier !== rightTier) return leftTier - rightTier;
      return left.indexerId < right.indexerId ? -1 : left.indexerId > right.indexerId ? 1 : 0;
    }),
  };

  return {
    candidates,
    outcomes,
    deadlineExceeded: deadlineHit,
    routing,
  };
}
