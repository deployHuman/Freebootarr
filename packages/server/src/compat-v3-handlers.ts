/**
 * The route bodies of the v3 compatibility surface for the large controllers:
 * episodes, series/movies, queue, history, release search and commands. The
 * router in `compat.ts` selects the controller and delegates here.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  effectiveSettings,
  mediaIndexerCategories,
  searchTiers,
  toHistory,
  toQueue,
  toRelease,
  writeCompatEpisodeMonitors,
  type MediaType,
} from "@freebootarr/core";
import { handleCommand, releaseSearch } from "./compat-commands.js";
import {
  allMovieResources,
  allSeriesEntries,
  builtEpisodes,
  createCompatMovie,
  createCompatSeries,
  episodeListFor,
  isoNow,
  movieResourceMatches,
  seriesEntryMatches,
} from "./compat-identity.js";
import { reportedQueue } from "./downloads.js";
import { HttpError, integerParam, objectBody, readJson, requireMethod, send } from "./http.js";
import { idParam, pageOf, pageWindow } from "./compat-v3-helpers.js";
import type { CompatDeps } from "./compat-v3-deps.js";

export async function handleEpisodeRoute(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  segments: readonly string[],
  deps: CompatDeps,
): Promise<boolean> {
    if (segments.length === 1) {
      if (!requireMethod(request, response, ["GET"])) return true;
      const episodes = episodeListFor(url, deps).map((entry) => ({
        id: entry.id,
        seriesId: entry.seriesId,
        tvdbId: entry.tvdbId,
        seasonNumber: entry.seasonNumber,
        episodeNumber: entry.episodeNumber,
        absoluteEpisodeNumber: entry.absoluteEpisodeNumber,
        title: entry.title,
        airDate: entry.airDate,
        hasFile: entry.hasFile,
        monitored: entry.monitored,
        episodeFileId: entry.episodeFileId,
        unverifiedSceneNumbering: entry.unverifiedSceneNumbering,
        sceneSeasonNumber: entry.sceneSeasonNumber,
        sceneAbsoluteEpisodeNumber: entry.sceneAbsoluteEpisodeNumber,
      }));
      send(response, 200, episodes);
      return true;
    }
    if (segments.length === 2 && segments[1] === "monitor") {
      if (!requireMethod(request, response, ["PUT"])) return true;
      const body = objectBody(await readJson(request));
      if (!Array.isArray(body.episodeIds) || body.episodeIds.length === 0) {
        throw new HttpError(400, "episodeIds must be a non-empty array of positive integers");
      }
      const ids: number[] = [];
      for (const raw of body.episodeIds) {
        if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1) {
          throw new HttpError(400, "episodeIds must be positive integers");
        }
        ids.push(raw);
      }
      if (typeof body.monitored !== "boolean") {
        throw new HttpError(400, "monitored must be a boolean");
      }
      const now = builtEpisodes(deps);
      const byId = new Map(now.map((entry) => [entry.id, entry] as const));
      const updates = new Map<string, { episodeKey: string; monitored: boolean }[]>();
      for (const id of ids) {
        const found = byId.get(id);
        if (found === undefined) throw new HttpError(404, `episode ${id} not found`);
        const list = updates.get(found.seriesKey) ?? [];
        list.push({ episodeKey: found.episodeKey, monitored: body.monitored });
        updates.set(found.seriesKey, list);
      }
      const at = isoNow(deps);
      for (const [seriesKey, entries] of updates) {
        writeCompatEpisodeMonitors(seriesKey, entries, at);
      }
      const refreshed = builtEpisodes(deps);
      const wanted = new Set(ids);
      send(
        response,
        200,
        refreshed
          .filter((entry) => wanted.has(entry.id))
          .map((entry) => ({
            id: entry.id,
            seriesId: entry.seriesId,
            tvdbId: entry.tvdbId,
            seasonNumber: entry.seasonNumber,
            episodeNumber: entry.episodeNumber,
            absoluteEpisodeNumber: entry.absoluteEpisodeNumber,
            title: entry.title,
            airDate: entry.airDate,
            hasFile: entry.hasFile,
            monitored: entry.monitored,
            episodeFileId: entry.episodeFileId,
            unverifiedSceneNumbering: entry.unverifiedSceneNumbering,
            sceneSeasonNumber: entry.sceneSeasonNumber,
            sceneAbsoluteEpisodeNumber: entry.sceneAbsoluteEpisodeNumber,
          })),
      );
      return true;
    }
    if (segments.length === 2) {
      if (!requireMethod(request, response, ["GET"])) return true;
      const target = idParam(segments[1]);
      const found = builtEpisodes(deps).find((entry) => entry.id === target);
      if (found === undefined) throw new HttpError(404, "episode not found");
      const { seriesKey: _seriesKey, episodeKey: _episodeKey, ...resource } = found;
      send(response, 200, resource);
      return true;
    }
    return false;
}

export async function handleLibraryRoute(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  method: string,
  controller: "series" | "movie",
  segments: readonly string[],
  deps: CompatDeps,
): Promise<boolean> {
    const mediaType: MediaType = controller === "series" ? "tv" : "movie";
    if (segments.length === 1) {
      if (method === "POST") {
        if (controller === "series") await createCompatSeries(request, response, deps);
        else await createCompatMovie(request, response, deps);
        return true;
      }
      if (!requireMethod(request, response, ["GET"])) return true;
      const resources =
        mediaType === "tv"
          ? allSeriesEntries(deps)
              .filter((entry) => seriesEntryMatches(entry, url))
              .map((entry) => entry.resource)
          : allMovieResources(deps).filter((resource) => movieResourceMatches(resource, url));
      // A filter miss is `[]`, never the whole library: Seerr's scanner reads a
      // 200 with no match as proof that the title is absent, and answering the
      // library instead would make every match look present.
      send(response, 200, resources);
      return true;
    }
    if (segments.length === 2) {
      if (!requireMethod(request, response, ["GET"])) return true;
      const target = idParam(segments[1]);
      const seriesEntry =
        mediaType === "tv"
          ? allSeriesEntries(deps).find(
              (entry) => entry.resource.id === target || entry.memberIds.includes(target),
            )
          : undefined;
      const resource =
        mediaType === "tv"
          ? seriesEntry?.resource
          : allMovieResources(deps).find((candidate) => candidate.id === target);
      if (resource === undefined) {
        throw new HttpError(404, `${controller} not found`);
      }
      send(response, 200, resource);
      return true;
    }
    return false;
}

export async function handleQueueRoute(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  deps: CompatDeps,
): Promise<boolean> {
    if (!requireMethod(request, response, ["GET"])) return true;
    // The queue read is the store's reported set, not its ledger: active,
    // failed and vanished rows, without the finished history.
    const grabs = await reportedQueue(deps.downloads.store);
    const paged = pageOf(grabs, url);
    send(response, 200, {
      page: paged.page,
      pageSize: paged.pageSize,
      // Sorting is fixed newest-first; echoing a requested key would claim we
      // applied it.
      sortKey: null,
      sortDirection: null,
      totalRecords: paged.totalRecords,
      records: paged.slice.map((grab) => toQueue(grab)),
    });
    return true;
}

export function handleHistoryRoute(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  deps: CompatDeps,
): boolean {
    if (!requireMethod(request, response, ["GET"])) return true;
    const { page, pageSize, offset } = pageWindow(url);
    const { decisions, total } = deps.history.page({ limit: pageSize, offset });
    send(response, 200, {
      page,
      pageSize,
      sortKey: null,
      sortDirection: null,
      totalRecords: total,
      records: decisions.map(toHistory),
    });
    return true;
}

export async function handleReleaseRoute(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  deps: CompatDeps,
): Promise<boolean> {
    if (!requireMethod(request, response, ["GET"])) return true;
    const { mediaType, id } = releaseSearch(url);
    const entry = deps.library.get(id);
    if (entry === null || entry.mediaType !== mediaType) {
      throw new HttpError(404, `no ${mediaType} with id ${id}`);
    }
    const limit = integerParam(url, "limit");
    const settings = effectiveSettings();
    const categories = mediaIndexerCategories(mediaType, settings);
    const common = {
      ...(limit === undefined ? {} : { limit }),
      ...(categories.length === 0 ? {} : { categories: [...categories] }),
    };
    const indexers = typeof deps.indexers === "function" ? deps.indexers() : deps.indexers;
    const result = await searchTiers(
      indexers,
      mediaType === "tv"
        ? { kind: "tv", query: entry.subjectName, ...common }
        : { kind: "movie", query: entry.subjectName, ...common },
      { settings },
    );
    send(
      response,
      200,
      result.candidates.map((candidate) =>
        toRelease(
          candidate,
          mediaType === "tv" ? { seriesId: id } : { movieId: id },
        ),
      ),
    );
    return true;
}

export async function handleCommandRoute(
  request: IncomingMessage,
  response: ServerResponse,
  method: string,
  segments: readonly string[],
  deps: CompatDeps,
): Promise<boolean> {
    if (segments.length === 1) {
      await handleCommand(request, response, method, deps);
      return true;
    }
    if (segments.length === 2) {
      if (!requireMethod(request, response, ["GET"])) return true;
      const record = deps.commands.get(idParam(segments[1]));
      if (record === null) throw new HttpError(404, "command not found");
      send(response, 200, record);
      return true;
    }
    return false;
}
