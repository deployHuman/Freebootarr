/**
 * The indexer leaves in a media type's settings scope: the canonical category
 * ids a search sends and the ordered site tiers it walks.
 *
 * One module owns the leaf names, the dotted-key builder and the tiers shape
 * check so the declaration table, the resolver, the media reader and the search
 * planner cannot drift on what a valid tier list is.
 */

import type { MediaType } from "../domain.js";

/** Canonical category ids sent when searching for one media type. */
export const MEDIA_INDEXER_CATEGORIES_LEAF = "indexers.categories";
/** Ordered site tiers a typed search walks; empty means every enabled site. */
export const MEDIA_INDEXER_TIERS_LEAF = "indexers.tiers";

export const MEDIA_INDEXER_CATEGORIES_HELP =
  "Categories searched for this media type. Leave empty to use each indexer's default; " +
  "selecting a category includes its subcategories, and categories an indexer does not " +
  "declare are skipped.";

export const MEDIA_INDEXER_TIERS_HELP =
  "Ordered site tiers for this media type; empty searches every enabled site. " +
  "Sites in one tier are searched together; if a tier finds nothing, the next tier is searched.";

/** An ordered list of tiers; each tier is a group of site provider row ids. */
export type SiteTiers = readonly (readonly string[])[];

/** The dotted storage key for one leaf in a media type's scope. */
export function mediaSettingKey(type: MediaType, leaf: string): string {
  return `media.${type}.${leaf}`;
}

/**
 * Validation messages for a raw tiers value; an empty array means valid.
 *
 * Tiers are 1-based in messages (a person sees "Tier 2", not index 1). A site
 * may appear once across the whole list because two tiers would make its
 * priority ambiguous.
 */
export function mediaTiersProblems(value: unknown): string[] {
  if (!Array.isArray(value)) return ["must be an array of site tiers"];

  const problems: string[] = [];
  const seen = new Map<string, number>();

  for (const [tierIndex, tier] of value.entries()) {
    const label = `tier ${tierIndex + 1}`;
    if (!Array.isArray(tier)) {
      problems.push(`${label} must be an array of site ids`);
      continue;
    }
    if (tier.length === 0) {
      problems.push(`${label} must contain at least one site id`);
      continue;
    }
    for (const [entryIndex, entry] of tier.entries()) {
      if (typeof entry !== "string" || entry.trim().length === 0) {
        problems.push(`${label} entry ${entryIndex} must be a non-empty site id`);
        continue;
      }
      if (entry !== entry.trim()) {
        problems.push(`${label} entry ${entryIndex} must not have surrounding whitespace`);
        continue;
      }
      const previous = seen.get(entry);
      if (previous !== undefined) {
        problems.push(`site ${entry} appears in tier ${previous} and tier ${tierIndex + 1}`);
        continue;
      }
      seen.set(entry, tierIndex + 1);
    }
  }

  return problems;
}

/**
 * Read a stored tiers value defensively. Validation refuses anything else at
 * write time; an invalid value read from elsewhere is treated as "all enabled
 * sites" rather than half a routing plan.
 */
export function asSiteTiers(value: unknown): SiteTiers {
  if (!Array.isArray(value)) return [];
  if (
    value.some(
      (tier) => !Array.isArray(tier) || tier.some((entry) => typeof entry !== "string"),
    )
  ) {
    return [];
  }
  return (value as string[][]).map((tier) => [...tier]);
}
