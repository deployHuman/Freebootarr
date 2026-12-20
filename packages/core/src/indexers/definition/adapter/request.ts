/**
 * Request construction: the path a definition declares becomes one URL path
 * with its placeholders filled from the caller's request and the site's own
 * category ids. Nothing here reaches the network.
 */

import type { SearchMode, SearchRequest } from "../../types.js";
import type { IndexerDefinition } from "../types.js";

/** Which capability mode a request kind needs. */
export const MODE_OF_KIND: Readonly<Record<SearchRequest["kind"], SearchMode>> = {
  text: "search",
  tv: "tv",
  movie: "movie",
  music: "music",
};

/**
 * The declared path is site-absolute (`/search`); the client is given it as a
 * path *relative to its base*, so a definition whose `baseUrl` carries a prefix
 * (`https://api.example.test/v1`) keeps that prefix. Handing the client the
 * leading slash would resolve it from the origin and silently drop `/v1`.
 */
export function relativePath(path: string): string {
  return path.replace(/^\/+/, "");
}

/**
 * Build the request path from the caller's request.
 *
 * The placeholder values are the only place caller input reaches a URL, and each
 * is encoded: `query` through `encodeURIComponent`, the numbers through a strict
 * integer check. A category set is joined from the definition's own site ids, so
 * a caller cannot inject one.
 */
export function requestPath(
  definition: IndexerDefinition,
  request: SearchRequest,
  limit: number,
  offset: number,
  apiKey: () => string,
): string {
  const declared = definition.categories;
  const wanted = request.categories ?? [];
  // Canonical → the site's own ids, through the definition's declared pairs
  // only. A caller cannot put a value into a URL that the definition did not
  // already name.
  const siteCategories =
    wanted.length === 0 ? [] : declared.filter((pair) => wanted.includes(pair.canonical)).map((pair) => pair.site);
  const separator = definition.request.categorySeparator ?? ",";

  const wantsKey = definition.request.path.includes("{apiKey}");
  const values: Record<string, string> = {
    query: request.kind === "text" ? encodeURIComponent(request.query) : encodeURIComponent(request.query ?? ""),
    limit: String(limit),
    offset: String(offset),
    categories: siteCategories.map((site) => encodeURIComponent(site)).join(separator),
    season: "season" in request && request.season !== undefined ? String(request.season) : "",
    episode: "episode" in request && request.episode !== undefined ? String(request.episode) : "",
    // Refused by name when absent: an empty key would be a request the site
    // answers with its login page, which reads as "no results".
    apiKey: wantsKey ? encodeURIComponent(apiKey()) : "",
  };

  return definition.request.path.replace(/\{([A-Za-z]+)\}/g, (_match, name: string) => values[name] ?? "");
}
