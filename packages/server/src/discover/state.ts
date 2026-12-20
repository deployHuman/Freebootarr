import {
  catalogKeyOf,
  catalogKeyOfWanted,
  combineWantedStatuses,
  DISCOVER_CARD_STATE,
  discoverAliasKey,
  effectiveSettings,
  isActiveWantedState,
  selectCatalogGroups,
  selectSubjectAliasesForMedia,
  selectSubjectPolicies,
  type DiscoverStateSnapshot,
  type WantedAcquireStatus,
} from "@freebootarr/core";
import { wantedStatusMap } from "../wanted-status.js";
import { nowOf, type DiscoverDeps } from "./deps.js";

/**
 * Local state checked against candidates: owned groups, active wanted items,
 * never policies and alias rows. The alias map is what joins a TMDB candidate
 * to a library title that was identified by TVDB or another provider.
 */
export function stateSnapshot(deps: DiscoverDeps): DiscoverStateSnapshot {
  const ownedCatalogKeys = new Set<string>();
  for (const group of selectCatalogGroups()) {
    if (group.fileCount <= 0) continue;
    ownedCatalogKeys.add(catalogKeyOf(group.mediaType, group.subjectKind, group.subjectId));
  }
  const wantedCatalogKeys = new Set<string>();
  for (const item of deps.store().list()) {
    if (isActiveWantedState(item.state)) wantedCatalogKeys.add(catalogKeyOfWanted(item));
  }
  const dismissedCatalogKeys = new Set<string>();
  for (const policy of selectSubjectPolicies()) {
    if (policy.tracking === "never") dismissedCatalogKeys.add(policy.catalogKey);
  }
  const aliasCatalogKeys = new Map<string, string>();
  for (const alias of selectSubjectAliasesForMedia()) {
    aliasCatalogKeys.set(
      discoverAliasKey(alias.provider, alias.providerId, alias.kind),
      alias.catalogKey,
    );
  }
  return {
    ownedCatalogKeys,
    wantedCatalogKeys,
    dismissedCatalogKeys,
    aliasCatalogKeys,
  };
}

export interface DiscoverCardWantedView {
  readonly phase: WantedAcquireStatus["phase"];
  readonly summary: string;
  readonly lastSearchedAt: string | null;
}

/**
 * The acquisition status of each wanted title on this page, keyed by catalog
 * key. A show's season entries share one key, so their statuses are combined
 * into the one badge the card has room for.
 */
export async function wantedCardStatuses(
  deps: DiscoverDeps,
): Promise<Map<string, DiscoverCardWantedView>> {
  const items = deps.store().list().filter((item) => isActiveWantedState(item.state));
  if (items.length === 0) return new Map();
  const statuses = await wantedStatusMap(items, {
    settings: effectiveSettings(),
    ...(deps.now === undefined ? {} : { now: nowOf(deps) }),
  });
  const grouped = new Map<string, WantedAcquireStatus[]>();
  for (const item of items) {
    const status = statuses.get(item.id);
    if (status === undefined) continue;
    const key = catalogKeyOfWanted(item);
    const list = grouped.get(key);
    if (list === undefined) grouped.set(key, [status]);
    else list.push(status);
  }
  const out = new Map<string, DiscoverCardWantedView>();
  for (const [key, list] of grouped) {
    const combined = combineWantedStatuses(list);
    if (combined === null) continue;
    out.set(key, {
      phase: combined.phase,
      summary: combined.summary,
      lastSearchedAt: combined.lastSearchedAt,
    });
  }
  return out;
}

export function withCardStatus<T extends { catalogKey: string; state: string }>(
  card: T,
  statuses: Map<string, DiscoverCardWantedView>,
): T & { wantedStatus?: DiscoverCardWantedView } {
  if (card.state !== DISCOVER_CARD_STATE.wanted) return card;
  const wantedStatus = statuses.get(card.catalogKey);
  return wantedStatus === undefined ? card : { ...card, wantedStatus };
}
