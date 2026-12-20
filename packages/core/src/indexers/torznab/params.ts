/**
 * Search-parameter construction for Torznab/Newznab.
 *
 * The declared caps set is the authority on which parameters a mode accepts.
 * A request that needs a parameter the tracker never declared is refused as
 * `unsupported` before any network call, and a filter that maps to no declared
 * category returns no results without a request, because an unfiltered search
 * would silently answer a different question than the caller asked.
 */

import { requireText } from "../../validators.js";
import { toNewznabCategories } from "../categories.js";
import { IndexerError, type SearchMode, type SearchRequest } from "../types.js";
import type { CapsSnapshot } from "./caps.js";

export const SEARCH_PARAMETER: Readonly<Record<SearchRequest["kind"], string>> = {
  text: "search",
  tv: "tvsearch",
  movie: "movie",
  music: "music",
};

/** The request kind `text` maps onto the caps mode named `search`. */
export const CAPS_MODE_FOR_KIND: Readonly<Record<SearchRequest["kind"], SearchMode>> = {
  text: "search",
  tv: "tv",
  movie: "movie",
  music: "music",
};

/**
 * The parameters a mode's caps declaration admits. The union is a fallback
 * for a capability object built by an older adapter; the Torznab parser
 * always fills the per-mode map, because a tracker may accept `q` for TV and
 * not for movies.
 */
function declaredParameters(
  snapshot: CapsSnapshot,
  mode: SearchMode,
): ReadonlySet<string> {
  const byMode = snapshot.capabilities.parametersByMode;
  if (byMode !== undefined) return new Set(byMode[mode] ?? []);
  return new Set(snapshot.capabilities.parameters);
}

function supportsOffset(snapshot: CapsSnapshot, mode: SearchMode): boolean {
  const byMode = snapshot.capabilities.parametersByMode;
  if (byMode !== undefined) return (byMode[mode] ?? []).includes("offset");
  return snapshot.capabilities.pagination === "offset";
}

function requireParameter(
  indexerName: string,
  declared: ReadonlySet<string>,
  mode: SearchMode,
  parameter: string,
): void {
  if (declared.has(parameter)) return;
  throw new IndexerError(
    "unsupported",
    `${indexerName}: ${mode} search does not declare the ${parameter} parameter`,
  );
}

export function searchParameters(
  indexerName: string,
  request: SearchRequest,
  snapshot: CapsSnapshot,
): Record<string, string> | null {
  const mode = CAPS_MODE_FOR_KIND[request.kind];
  const declared = declaredParameters(snapshot, mode);
  const parameters: Record<string, string> = {};
  const add = (name: string, value: string): void => {
    requireParameter(indexerName, declared, mode, name);
    parameters[name] = value;
  };

  switch (request.kind) {
    case "text":
      // `text` has no termless form in this port: without a declared `q`
      // there is no honest request to make, so the parameter is required.
      add("q", requireText(request.query, "query"));
      break;

    case "tv": {
      if (request.query !== undefined && request.query.trim().length > 0) {
        add("q", request.query.trim());
      }
      if (request.season !== undefined) {
        add("season", String(nonNegative(request.season, "season")));
      }
      if (request.episode !== undefined) {
        add("ep", String(nonNegative(request.episode, "episode")));
      } else if (request.absolute !== undefined) {
        // Torznab has no absolute-episode parameter; ep is the closest
        // standard slot and what sites exposing absolute numbering expect.
        add("ep", String(nonNegative(request.absolute, "absolute")));
      }
      break;
    }

    case "movie": {
      // A movie feed may be requested with no term at all; the id and year
      // parameters are selective on their own, and `t=movie` with no `q` is
      // how a tracker serves its recent-movies feed.
      if (request.query !== undefined && request.query.trim().length > 0) {
        add("q", request.query.trim());
      }
      if (request.year !== undefined) {
        add("year", String(nonNegative(request.year, "year")));
      }
      if (request.imdbId !== undefined) {
        add("imdbid", normaliseImdbId(request.imdbId));
      }
      if (request.tmdbId !== undefined) {
        add("tmdbid", digits(request.tmdbId, "tmdbId"));
      }
      break;
    }

    case "music": {
      if (request.query !== undefined && request.query.trim().length > 0) {
        add("q", request.query.trim());
      }
      if (request.artist !== undefined && request.artist.trim().length > 0) {
        add("artist", request.artist.trim());
      }
      if (request.album !== undefined && request.album.trim().length > 0) {
        add("album", request.album.trim());
      }
      break;
    }
  }

  if (request.limit !== undefined) {
    if (!Number.isInteger(request.limit) || request.limit < 1) {
      throw new TypeError("limit must be a positive integer");
    }
  }
  parameters.limit = String(
    Math.min(request.limit ?? snapshot.capabilities.limits.default, snapshot.capabilities.limits.max),
  );

  if (request.offset !== undefined) {
    if (!Number.isInteger(request.offset) || request.offset < 0) {
      throw new TypeError("offset must be a non-negative integer");
    }
    if (request.offset > 0) {
      // Sending an offset a tracker ignores re-serves page one, and a caller
      // that sees a full page asks again forever. An empty answer is the only
      // one that cannot be mistaken for "there is more".
      if (!supportsOffset(snapshot, mode)) return null;
      parameters.offset = String(request.offset);
    }
  }

  if (request.categories !== undefined && request.categories.length > 0) {
    for (const category of request.categories) {
      if (!Number.isInteger(category) || category < 0) {
        throw new TypeError("categories must contain non-negative integer ids");
      }
    }
    const mapped = toNewznabCategories(request.categories, [...snapshot.declared]);
    if (mapped.length === 0) return null;
    parameters.cat = mapped.join(",");
  }

  return parameters;
}

function nonNegative(value: number, field: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new TypeError(`${field} must be a non-negative integer`);
  }
  return value;
}

function digits(value: string, field: string): string {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) throw new TypeError(`${field} must be a numeric id`);
  return trimmed;
}

function normaliseImdbId(value: string): string {
  const trimmed = value.trim().replace(/^tt/i, "");
  if (!/^\d+$/.test(trimmed)) throw new TypeError("imdbId must be a numeric id");
  return trimmed;
}
