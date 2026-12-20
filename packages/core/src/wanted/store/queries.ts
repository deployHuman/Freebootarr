import { requireText } from "../../validators.js";
import { catalogKeyOfWanted, isActiveWantedState } from "../../library/catalog.js";
import { WANTED_SCOPE, type WantedFilter, type WantedItem } from "../types.js";
import { copy } from "./item.js";

/** The items matching a filter, as internal references. */
export function matching(items: readonly WantedItem[], filter: WantedFilter): WantedItem[] {
  return items.filter(
    (item) =>
      (filter.domainId === undefined || item.domainId === filter.domainId) &&
      (filter.mediaType === undefined || item.mediaType === filter.mediaType) &&
      (filter.state === undefined || item.state === filter.state) &&
      (filter.scope === undefined ||
        filter.scope === WANTED_SCOPE.all ||
        (filter.scope === WANTED_SCOPE.active
          ? isActiveWantedState(item.state)
          : !isActiveWantedState(item.state))) &&
      (filter.catalogKey === undefined || catalogKeyOfWanted(item) === filter.catalogKey),
  );
}

export function listWanted(
  items: readonly WantedItem[],
  filter: WantedFilter = {},
): WantedItem[] {
  return matching(items, filter).map(copy);
}

export function listWhereWanted(
  items: readonly WantedItem[],
  predicate: (item: WantedItem) => boolean,
): WantedItem[] {
  return items.filter(predicate).map(copy);
}

export function pageWanted(
  items: readonly WantedItem[],
  filter: WantedFilter,
  limit: number,
  offset: number,
): { items: WantedItem[]; total: number } {
  const matches = matching(items, filter);
  const start = Math.min(Math.max(offset, 0), matches.length);
  return {
    items: matches.slice(start, start + Math.max(limit, 0)).map(copy),
    total: matches.length,
  };
}

export function getWanted(items: readonly WantedItem[], id: string): WantedItem | null {
  requireText(id, "id");
  const item = items.find((entry) => entry.id === id);
  return item === undefined ? null : copy(item);
}
