/**
 * Turn a media type's configured tiers into the adapters a search may ask.
 *
 * A text search has no media type and keeps every enabled site in one implicit
 * tier. A typed search with no configured tiers does the same, so the default
 * install behaves exactly as before. A configured tier list is both the
 * allow-list and the order: adapters in no tier come back as `excluded`
 * receipts, and configured ids that match no known site are reported rather
 * than silently ignored.
 */

import type { MediaType } from "../../domain.js";
import type { Indexer } from "../../indexers/index.js";
import { mediaIndexerTiers } from "../../media/index.js";
import { effectiveSettings, type Settings } from "../../settings.js";
import {
  MEDIA_INDEXER_TIERS_LEAF,
  mediaSettingKey,
} from "../../settings/media-indexers.js";
import {
  SEARCH_SKIP_REASONS,
  type PlannedTier,
  type SearchSkippedSite,
  type SiteTierPlan,
} from "./types.js";

function implicitTier<T extends Pick<Indexer, "id" | "name">>(
  indexers: readonly T[],
): PlannedTier<T> {
  return {
    tier: 1,
    siteIds: indexers.map((indexer) => indexer.id),
    indexers,
    unmatched: [],
  };
}

/**
 * Build the ordered tier plan for one media type.
 *
 * `knownSiteIds` includes sites that exist but could not be built, so an
 * unavailable site named in a tier is not reported as an unmatched id.
 */
export function planSiteTiers<T extends Pick<Indexer, "id" | "name">>(
  indexers: readonly T[],
  mediaType: MediaType | null,
  settings: Settings = effectiveSettings(),
  knownSiteIds: readonly string[] = indexers.map((indexer) => indexer.id),
): SiteTierPlan<T> {
  if (mediaType === null) {
    return {
      mediaType: null,
      setting: null,
      configured: false,
      tiers: [implicitTier(indexers)],
      excluded: [],
      unmatched: [],
    };
  }

  const setting = mediaSettingKey(mediaType, MEDIA_INDEXER_TIERS_LEAF);
  const configuredTiers = mediaIndexerTiers(mediaType, settings);
  if (configuredTiers.length === 0) {
    return {
      mediaType,
      setting,
      configured: false,
      tiers: [implicitTier(indexers)],
      excluded: [],
      unmatched: [],
    };
  }

  const byId = new Map(indexers.map((indexer) => [indexer.id, indexer]));
  const known = new Set(knownSiteIds);
  const placed = new Set<string>();
  const unmatchedSeen = new Set<string>();
  const unmatched: string[] = [];
  const tiers: PlannedTier<T>[] = [];

  configuredTiers.forEach((tierIds, index) => {
    const tierIndexers: T[] = [];
    const tierUnmatched: string[] = [];

    for (const siteId of tierIds) {
      if (placed.has(siteId)) continue;
      const indexer = byId.get(siteId);
      if (indexer !== undefined) {
        placed.add(siteId);
        tierIndexers.push(indexer);
      }
      if (!known.has(siteId) && !unmatchedSeen.has(siteId)) {
        unmatchedSeen.add(siteId);
        tierUnmatched.push(siteId);
        unmatched.push(siteId);
      }
    }

    tiers.push({
      tier: index + 1,
      siteIds: [...tierIds],
      indexers: tierIndexers,
      unmatched: tierUnmatched,
    });
  });

  const excluded: SearchSkippedSite[] = indexers
    .filter((indexer) => !placed.has(indexer.id))
    .map((indexer) => ({
      indexerId: indexer.id,
      indexerName: indexer.name,
      reason: SEARCH_SKIP_REASONS.notInTiers,
      setting,
      tier: null,
    }));

  return {
    mediaType,
    setting,
    configured: true,
    tiers,
    excluded,
    unmatched,
  };
}

/** Every unique adapter across the plan, in tier order. */
export function planIndexers<T extends Pick<Indexer, "id" | "name">>(
  plan: SiteTierPlan<T>,
): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const tier of plan.tiers) {
    for (const indexer of tier.indexers) {
      if (seen.has(indexer.id)) continue;
      seen.add(indexer.id);
      out.push(indexer);
    }
  }
  return out;
}
