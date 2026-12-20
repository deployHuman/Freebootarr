/**
 * Item browsing over the MediaBrowser Items API: search, single-item lookup,
 * recently added and a user's favourites.
 *
 * Each read builds its route through `requests.ts`, walks the page loop in
 * `pagination.ts` and returns shapes mapped by `mapping.ts`; the client facade
 * passes the bounded page ceiling in so the clamp has one home.
 */

import type { MediaFavourite, MediaItem } from "../media-server.js";
import type { IntegrationHttp } from "../request.js";
import { IntegrationError } from "../errors.js";
import { normaliseFavourites, normaliseItems, requireItems } from "./mapping.js";
import { collectPages } from "./pagination.js";
import {
  favouritesRequest,
  itemRequest,
  recentlyAddedRequest,
  requiredId,
  searchRequest,
} from "./requests.js";

export async function searchItems(
  http: IntegrationHttp,
  maxSearchLimit: number,
  term: string,
  limit: number,
): Promise<readonly MediaItem[]> {
  const route = searchRequest(term, limit, maxSearchLimit);
  const response = await http.request(route, "the search request");
  return normaliseItems(http.readJson(response, "the search response"));
}

export async function lookupItem(http: IntegrationHttp, id: string): Promise<MediaItem | null> {
  const route = itemRequest(id);
  const response = await http.request(route, "the item lookup", { allowNotFound: true });
  if (response === null) return null;
  const items = normaliseItems(http.readJson(response, "the item response"));
  return items[0] ?? null;
}

export async function recentlyAddedItems(
  http: IntegrationHttp,
  maxSearchLimit: number,
  limit: number,
): Promise<readonly MediaItem[]> {
  const route = recentlyAddedRequest(limit, maxSearchLimit);
  const response = await http.request(route, "the recently added request");
  return normaliseItems(http.readJson(response, "the recently added response"));
}

export async function readFavourites(
  http: IntegrationHttp,
  maxSearchLimit: number,
  userId: string,
  limit: number,
): Promise<readonly MediaFavourite[]> {
  const owner = requiredId(userId, "user id");
  if (!Number.isInteger(limit) || limit < 1) {
    throw new IntegrationError("invalid", "limit must be a positive integer");
  }

  const favourites = await collectPages<MediaFavourite>(
    async (startIndex, pageSize) => {
      const route = favouritesRequest(owner, startIndex, pageSize);
      const response = await http.request(route, "the favourites request");
      const payload = http.readJson(response, "the favourites response");
      const page = requireItems(payload, "the favourites response did not contain an Items array");
      return {
        rows: page.items.length,
        entries: normaliseFavourites(page.items),
        total: page.total,
      };
    },
    {
      pageSize: (collected) => Math.min(maxSearchLimit, limit - collected),
      limit,
    },
  );
  return favourites.slice(0, limit);
}
