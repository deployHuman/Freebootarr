/**
 * Search routes.
 *
 * A router module, not part of `app.ts`: `handleSearch` returns true when it
 * handled the request and false otherwise, so the parent mounts it with one
 * line and this file knows nothing else about the HTTP surface.
 *
 * One route, `GET /api/search`, because fan-out is a query: it writes nothing,
 * so the CLI and the UI can call it without a dry-run mode. The response is the
 * merged list the ranking engine consumes plus one row per indexer, so a caller
 * can see who answered, who refused a mode and why — an empty list alone would
 * not say whether the library is empty or every indexer was down.
 *
 * A typed request (`mode=movie|tv|music`) walks that media type's configured
 * site tiers (`media.<type>.indexers.tiers`); `routing` carries the planned
 * tiers, the winning tier and one skipped receipt per site not asked, so a
 * tier decision is as visible as a refusal. A text request has no media type
 * and asks every enabled site in one implicit tier.
 *
 * Links are not echoed. A Torznab download URL carries the indexer's apikey and
 * a magnet can carry a tracker passkey; this API is read from a terminal whose
 * output is logged. Provider identifiers can contain those same links, so the
 * candidate names the indexer and an opaque reference the server can resolve.
 *
 * The indexer list is a dependency rather than a global. Production resolves
 * it from the registry after the request matches this route and validates.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  effectiveSettings,
  mediaIndexerCategories,
  normaliseTorrentHash,
  searchTiers,
  type Indexer,
  type IndexerSearchOutcome,
  type Logger,
  type Release,
  type SearchCandidate,
  type SearchRequest,
  type SearchRequestBase,
} from "@freebootarr/core";
import {
  HttpError,
  integerParam,
  optionalQueryText,
  queryValue,
  requireMethod,
  requireText,
  send,
} from "./http.js";
import { searchResultRef } from "./search-deps.js";

const SEARCH_MODES = ["text", "tv", "movie", "music"] as const;

export interface SearchDeps {
  /** The configured indexers, resolved from the provider registry per request. */
  readonly indexers: readonly Indexer[];
  /**
   * Providers that exist but could not be built, with the reason. Reported in
   * the response so a configured-but-broken tracker is visible here rather than
   * looking like a tracker that simply had nothing.
   */
  readonly unavailable?: readonly { providerId: string; reason: string }[];
  readonly logger?: Logger;
}

/** Standalone calls can supply their own dependency or get an empty list. */
export function defaultSearchDeps(): SearchDeps {
  return { indexers: [] };
}

function countParam(url: URL, name: string): number | undefined {
  const value = integerParam(url, name);
  if (value !== undefined && value < 0) throw new HttpError(400, `${name} must not be negative`);
  return value;
}

function categoriesParam(url: URL): readonly number[] | undefined {
  const raw = queryValue(url, "categories");
  if (raw === undefined || raw.trim().length === 0) return undefined;

  return raw.split(",").map((part) => {
    const value = Number(part.trim());
    if (!Number.isInteger(value) || value < 0) {
      throw new HttpError(400, "categories must be comma-separated non-negative integers");
    }
    return value;
  });
}

function baseRequest(url: URL): SearchRequestBase {
  const categories = categoriesParam(url);
  const limit = countParam(url, "limit");
  const offset = countParam(url, "offset");

  return {
    ...(categories === undefined ? {} : { categories }),
    ...(limit === undefined ? {} : { limit }),
    ...(offset === undefined ? {} : { offset }),
  };
}

/** The mode names the request kind; `text` is the generic search mode. */
function searchRequestOf(url: URL): SearchRequest {
  const raw = queryValue(url, "mode") ?? "text";
  const mode = SEARCH_MODES.find((candidate) => candidate === raw);
  if (mode === undefined) {
    throw new HttpError(400, `mode must be one of ${SEARCH_MODES.join(", ")}`);
  }

  const base = baseRequest(url);
  const mediaBase = (mediaType: "tv" | "movie" | "music"): SearchRequestBase => {
    if (base.categories !== undefined) return base;
    const categories = mediaIndexerCategories(mediaType, effectiveSettings());
    return categories.length === 0 ? base : { ...base, categories: [...categories] };
  };
  switch (mode) {
    case "text":
      return { kind: "text", query: requireText(queryValue(url, "q"), "q"), ...base };
    case "tv": {
      const query = optionalQueryText(url, "q");
      const season = countParam(url, "season");
      const episode = countParam(url, "episode");
      const absolute = countParam(url, "absolute");
      return {
        kind: "tv",
        ...mediaBase("tv"),
        ...(query === undefined ? {} : { query }),
        ...(season === undefined ? {} : { season }),
        ...(episode === undefined ? {} : { episode }),
        ...(absolute === undefined ? {} : { absolute }),
      };
    }
    case "movie": {
      const year = countParam(url, "year");
      const imdbId = optionalQueryText(url, "imdbId");
      const tmdbId = optionalQueryText(url, "tmdbId");
      return {
        kind: "movie",
        query: requireText(queryValue(url, "q"), "q"),
        ...mediaBase("movie"),
        ...(year === undefined ? {} : { year }),
        ...(imdbId === undefined ? {} : { imdbId }),
        ...(tmdbId === undefined ? {} : { tmdbId }),
      };
    }
    case "music": {
      const query = optionalQueryText(url, "q");
      const artist = optionalQueryText(url, "artist");
      const album = optionalQueryText(url, "album");
      return {
        kind: "music",
        ...mediaBase("music"),
        ...(query === undefined ? {} : { query }),
        ...(artist === undefined ? {} : { artist }),
        ...(album === undefined ? {} : { album }),
      };
    }
  }
}

/**
 * Field-by-field rather than a spread: a new field on `Release` has to be
 * considered for the API surface instead of leaking by default.
 */
function releaseView(release: Release, ref: string): Record<string, unknown> {
  return {
    id: ref,
    title: release.title,
    sizeBytes: release.sizeBytes,
    publishedAt: release.publishedAt,
    categories: release.categories,
    indexerCategories: release.indexerCategories,
    guid: ref,
    protocol: release.protocol,
    seeders: release.seeders,
    peers: release.peers,
    infoHash: normaliseTorrentHash(release.infoHash),
  };
}

function candidateView(candidate: SearchCandidate): Record<string, unknown> {
  const { indexerId, release } = candidate.origin;
  const ref = searchResultRef(indexerId, release.guid);
  return {
    id: ref,
    key: candidate.key.tier === "guid" ? { tier: "guid", value: ref } : candidate.key,
    indexerCount: candidate.indexerCount,
    release: releaseView(candidate.release, ref),
    origin: { indexerId },
    sources: candidate.sources.map((source) => ({
      indexerId: source.indexerId,
      indexerName: source.indexerName,
      guid: searchResultRef(source.indexerId, source.guid),
      seeders: source.seeders,
      sizeBytes: source.sizeBytes,
      publishedAt: source.publishedAt,
    })),
  };
}

function statusCounts(outcomes: readonly IndexerSearchOutcome[]) {
  const counts = { answered: 0, refused: 0, failed: 0, timedOut: 0 };
  for (const outcome of outcomes) {
    switch (outcome.status) {
      case "ok":
        counts.answered += 1;
        break;
      case "refused":
        counts.refused += 1;
        break;
      case "failed":
        counts.failed += 1;
        break;
      case "timeout":
        counts.timedOut += 1;
        break;
    }
  }
  return counts;
}

export async function handleSearch(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  _method: string,
  deps: SearchDeps | (() => SearchDeps) = defaultSearchDeps,
): Promise<boolean> {
  if (path !== "/api/search") return false;
  // The 405 was written by the helper; returning true says "handled".
  if (!requireMethod(request, response, ["GET"])) return true;

  const searchRequest = searchRequestOf(url);
  const source = typeof deps === "function" ? deps() : deps;
  const knownSiteIds = [
    ...source.indexers.map((indexer) => indexer.id),
    ...(source.unavailable ?? []).map((entry) => entry.providerId),
  ];
  const result = await searchTiers(source.indexers, searchRequest, {
    settings: effectiveSettings(),
    knownSiteIds,
    ...(source.logger === undefined ? {} : { logger: source.logger }),
  });
  const queried = result.outcomes.length;

  let note: string | undefined;
  if (source.indexers.length === 0) {
    note =
      source.unavailable === undefined || source.unavailable.length === 0
        ? "no indexers configured"
        : "every configured indexer is unavailable; see `unavailable`";
  } else if (result.routing.configured && queried === 0 && !result.deadlineExceeded) {
    note = `search order for ${result.routing.mediaType ?? "this media type"} names no enabled site; see \`routing\``;
  }

  send(response, 200, {
    candidates: result.candidates.map(candidateView),
    outcomes: result.outcomes,
    deadlineExceeded: result.deadlineExceeded,
    counts: {
      indexers: queried,
      ...statusCounts(result.outcomes),
      candidates: result.candidates.length,
    },
    routing: result.routing,
    ...(source.unavailable === undefined || source.unavailable.length === 0
      ? {}
      : { unavailable: source.unavailable }),
    ...(note === undefined ? {} : { note }),
  });

  return true;
}
