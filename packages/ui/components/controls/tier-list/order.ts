/**
 * Pure edits for an ordered tier list. Every helper returns a fresh array and
 * never mutates the value it was given; the editor owns the only state.
 */

export type SiteTiers = readonly (readonly string[])[];

/** Coerce an unknown stored setting into the nested id arrays the control edits. */
export function asTiers(value: unknown): string[][] {
  if (!Array.isArray(value)) return [];
  const tiers: string[][] = [];
  for (const tier of value) {
    if (!Array.isArray(tier)) continue;
    tiers.push(tier.filter((id: unknown): id is string => typeof id === "string"));
  }
  return tiers;
}

export function tierProblems(tiers: SiteTiers): string[] {
  const problems: string[] = [];
  const seen = new Map<string, number>();
  tiers.forEach((tier, index) => {
    if (tier.length === 0) problems.push(`Tier ${index + 1} needs at least one site.`);
    for (const siteId of tier) {
      const first = seen.get(siteId);
      if (first === undefined) {
        seen.set(siteId, index);
      } else if (first === index) {
        problems.push(`Site ${siteId} is listed more than once in Tier ${index + 1}.`);
      } else {
        problems.push(
          `Site ${siteId} is in more than one tier: Tier ${first + 1} and Tier ${index + 1}.`,
        );
      }
    }
  });
  return problems;
}

export function seedTiersFromSites(ids: readonly string[]): string[][] {
  return ids.length === 0 ? [] : [[...ids]];
}

/** Remove a site from every tier, then append it to the chosen tier (or nowhere). */
export function assignSite(
  tiers: SiteTiers,
  siteId: string,
  toTierIndex: number | null,
): string[][] {
  const next = tiers.map((tier) => tier.filter((id) => id !== siteId));
  if (
    toTierIndex !== null &&
    Number.isInteger(toTierIndex) &&
    toTierIndex >= 0 &&
    toTierIndex < next.length
  ) {
    next[toTierIndex]?.push(siteId);
  }
  return next;
}

export function moveTier(tiers: SiteTiers, from: number, to: number): string[][] {
  const next = tiers.map((tier) => [...tier]);
  if (
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from === to ||
    from < 0 ||
    to < 0 ||
    from >= next.length ||
    to >= next.length
  ) {
    return next;
  }
  const [moved] = next.splice(from, 1);
  if (moved !== undefined) next.splice(to, 0, moved);
  return next;
}

export function removeTier(tiers: SiteTiers, index: number): string[][] {
  return tiers.filter((_, position) => position !== index).map((tier) => [...tier]);
}

export function appendTier(tiers: SiteTiers): string[][] {
  return [...tiers.map((tier) => [...tier]), []];
}
