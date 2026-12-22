import type { ServerResponse } from "node:http";
import {
  discoverShelfInfo,
  effectiveSettings,
  mediaEnabled,
  type DiscoverBrowseResult,
  type DiscoverProviderStatus,
  type DiscoverShelfPageResult,
  type DiscoverSearchResult,
  type ScreenDiscoverMedia,
  type Settings,
} from "@freebootarr/core";
import { HttpError, queryValue, send } from "../http.js";
import { nowOf, providerStatus, requireProvider, type DiscoverDeps } from "./deps.js";
import { genreParam, mediaParam, pageParam } from "./params.js";
import { serviceFor } from "./service.js";
import { stateSnapshot, wantedCardStatuses, withCardStatus } from "./state.js";

function emptyBrowse(
  media: ScreenDiscoverMedia,
  genre: number | null,
  status: DiscoverProviderStatus,
  settings: Settings,
  generatedAt: string,
): DiscoverBrowseResult & { provider: DiscoverProviderStatus } {
  return {
    media,
    shelves: [],
    genres: [],
    selectedGenre: genre,
    region: settings.discover.region,
    language: settings.discover.language,
    tvWantDefault: settings.discover.tv_want,
    generatedAt,
    provider: status,
  };
}

export async function handleBrowse(
  response: ServerResponse,
  url: URL,
  deps: DiscoverDeps,
): Promise<void> {
  const media = mediaParam(queryValue(url, "media"), "movie");
  const genre = genreParam(url);
  const settings = effectiveSettings();
  const generatedAt = nowOf(deps);
  const baseStatus = providerStatus(deps);
  if (!mediaEnabled(media)) {
    const status: DiscoverProviderStatus = {
      available: false,
      reason: `${media} is disabled; enable media.${media}.enabled to browse ${media} discovery`,
    };
    send(response, 200, emptyBrowse(media, genre, status, settings, generatedAt));
    return;
  }
  if (!baseStatus.available) {
    send(response, 200, emptyBrowse(media, genre, baseStatus, settings, generatedAt));
    return;
  }
  const tmdb = requireProvider(deps);
  const service = serviceFor(tmdb, settings.discover.snapshot_ttl_ms, deps);
  const result = await service.browse({
    media,
    genre,
    region: settings.discover.region,
    language: settings.discover.language,
    displayOriginalTitles: settings.discover.display_original_titles,
    shelfSize: settings.discover.shelf_size,
    newSeriesDays: settings.discover.new_series_days,
    tvWantDefault: settings.discover.tv_want,
    state: stateSnapshot(deps),
  });
  const statuses = await wantedCardStatuses(deps);
  send(response, 200, {
    ...result,
    shelves: result.shelves.map((shelf) => ({
      ...shelf,
      cards: shelf.cards.map((card) => withCardStatus(card, statuses)),
    })),
    generatedAt,
    provider: baseStatus,
  });
}

export async function handleShelf(
  response: ServerResponse,
  url: URL,
  deps: DiscoverDeps,
): Promise<void> {
  const media = mediaParam(queryValue(url, "media"), "movie");
  const shelfId = (queryValue(url, "shelf") ?? "").trim();
  if (shelfId === "") throw new HttpError(400, "shelf is required");
  const info = discoverShelfInfo(media, shelfId);
  if (info === null) throw new HttpError(400, `${shelfId} is not a ${media} shelf`);
  const page = pageParam(url);
  const genre = genreParam(url);
  const settings = effectiveSettings();
  const generatedAt = nowOf(deps);
  const baseStatus = providerStatus(deps);
  const empty = (
    status: DiscoverProviderStatus,
  ): DiscoverShelfPageResult & { provider: DiscoverProviderStatus } => ({
    media,
    shelfId: info.id,
    label: info.label,
    description: info.description,
    cards: [],
    error: null,
    stale: false,
    page,
    totalPages: 1,
    hasMore: false,
    genres: [],
    selectedGenre: genre,
    region: settings.discover.region,
    language: settings.discover.language,
    generatedAt,
    provider: status,
  });
  if (!mediaEnabled(media)) {
    send(
      response,
      200,
      empty({
        available: false,
        reason: `${media} is disabled; enable media.${media}.enabled to browse ${media} discovery`,
      }),
    );
    return;
  }
  if (!baseStatus.available) {
    send(response, 200, empty(baseStatus));
    return;
  }
  const tmdb = requireProvider(deps);
  const service = serviceFor(tmdb, settings.discover.snapshot_ttl_ms, deps);
  const result = await service.shelfPage({
    media,
    shelf: shelfId,
    page,
    genre,
    region: settings.discover.region,
    language: settings.discover.language,
    displayOriginalTitles: settings.discover.display_original_titles,
    shelfSize: settings.discover.shelf_size,
    newSeriesDays: settings.discover.new_series_days,
    state: stateSnapshot(deps),
  });
  const statuses = await wantedCardStatuses(deps);
  send(response, 200, {
    ...result,
    cards: result.cards.map((card) => withCardStatus(card, statuses)),
    generatedAt,
    provider: baseStatus,
  });
}

export async function handleSearch(
  response: ServerResponse,
  url: URL,
  deps: DiscoverDeps,
): Promise<void> {
  const media = mediaParam(queryValue(url, "media"), "movie");
  const query = queryValue(url, "q");
  if (query === undefined || query.trim() === "") {
    throw new HttpError(400, "q is required");
  }
  const genre = genreParam(url);
  const page = pageParam(url);
  const settings = effectiveSettings();
  const generatedAt = nowOf(deps);
  const baseStatus = providerStatus(deps);
  if (!mediaEnabled(media)) {
    const status: DiscoverProviderStatus = {
      available: false,
      reason: `${media} is disabled; enable media.${media}.enabled to search ${media} discovery`,
    };
    send(response, 200, {
      media,
      query: query.trim(),
      selectedGenre: genre,
      cards: [],
      page,
      totalPages: 1,
      hasMore: false,
      generatedAt,
      provider: status,
    } satisfies DiscoverSearchResult & { provider: DiscoverProviderStatus });
    return;
  }
  if (!baseStatus.available) {
    send(response, 200, {
      media,
      query: query.trim(),
      selectedGenre: genre,
      cards: [],
      page,
      totalPages: 1,
      hasMore: false,
      generatedAt,
      provider: baseStatus,
    } satisfies DiscoverSearchResult & { provider: DiscoverProviderStatus });
    return;
  }
  const tmdb = requireProvider(deps);
  const service = serviceFor(tmdb, settings.discover.snapshot_ttl_ms, deps);
  const result = await service.search({
    media,
    query,
    genre,
    page,
    language: settings.discover.language,
    displayOriginalTitles: settings.discover.display_original_titles,
    limit: settings.discover.shelf_size,
    state: stateSnapshot(deps),
  });
  const statuses = await wantedCardStatuses(deps);
  send(response, 200, {
    ...result,
    cards: result.cards.map((card) => withCardStatus(card, statuses)),
    generatedAt,
    provider: baseStatus,
  });
}
