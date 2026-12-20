/**
 * Identity and resource projection for the compat surface.
 *
 * Moved out of `compat.ts` without changing a response: the helpers here read
 * the compat title record and the library, build the v3 resources and turn a
 * create request into a stored identity. The router in `compat.ts` mounts them.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  EVENT_TYPE,
  appendEvent,
  applyPolicyUpdate,
  catalogKeyOf,
  compatEpisodeId,
  episodeInventory,
  MOVIE_FEATURE_DOMAIN_ID,
  parseTvSubjectId,
  qualityProfileIdFor,
  selectCompatEpisodeMonitors,
  selectCompatTitleById,
  selectCompatTitles,
  selectSubjectMetadataByKey,
  selectSubjectPolicy,
  WANTED_STATE,
  WantedCapError,
  writeCompatTitle,
  writeSubjectMetadata,
  writeSubjectPolicy,
  type CompatTitleRecord,
  type EpisodeResource,
  type LibraryEntry,
  type Logger,
  type MediaType,
  type RootFolderResource,
  type SubjectMetadataRecord,
  type WantedItem,
  type WantedItemInput,
} from "@freebootarr/core";
import {
  groupLibrary,
  toEpisodeResource,
  toMovieRecordResource,
  toMovieResource,
  toSeriesRecordResource,
  toSeriesResource,
  type CompatMovieResource,
  type CompatSeriesResource,
  type LibraryGroup,
} from "./compat-projection.js";
import { HttpError, integerParam, objectBody, readJson, requireText, send } from "./http.js";
import type { LibraryDeps } from "./library.js";

/** Attribution for the record. A request never supplies it. */
export const COMPAT_ACTOR = "compat:api";

/** `/series` is unpaged in v3; this is how far we will walk the library for it. */
const COLLECT_PAGE_SIZE = 500;
const COLLECT_MAX_PAGES = 20;

/** The ports these helpers read; `CompatDeps` in `compat.ts` satisfies it. */
export interface CompatIdentityDeps {
  readonly library: Pick<LibraryDeps, "list" | "get">;
  readonly logger: Logger;
  readonly roots: () => readonly RootFolderResource[];
  readonly wanted?: {
    readonly list: () => readonly WantedItem[];
    readonly add?: (input: WantedItemInput, actor: string) => unknown;
  };
  readonly now: () => number;
}

export function isoNow(deps: Pick<CompatIdentityDeps, "now">): string {
  return new Date(deps.now()).toISOString();
}

function monitoredOf(
  _deps: CompatIdentityDeps,
  catalogKey: string,
  record?: CompatTitleRecord | null,
): boolean {
  const policy = selectSubjectPolicy(catalogKey);
  if (policy !== null) {
    return policy.tracking === "future" || policy.tracking === "all";
  }
  return record?.monitored ?? false;
}

export interface SeriesEntry {
  readonly seriesKey: string;
  readonly resource: CompatSeriesResource;
  readonly memberIds: readonly number[];
}

function groupSeriesKey(group: LibraryGroup): string {
  const primary = group.entries[0];
  if (primary === undefined) return "";
  return parseTvSubjectId(primary.subjectId)?.seriesKey ?? primary.subjectId;
}

export function allSeriesEntries(deps: CompatIdentityDeps): SeriesEntry[] {
  const groups = groupLibrary(collect(deps, "tv"));
  const records = selectCompatTitles("tv");
  const recordByKey = new Map(records.map((record) => [record.catalogKey, record] as const));
  const used = new Set<string>();
  const entries: SeriesEntry[] = [];
  for (const group of groups) {
    const key = groupSeriesKey(group);
    if (key.length === 0) continue;
    const catalogKey = catalogKeyOf("tv", "series", key);
    const record = recordByKey.get(catalogKey);
    if (record !== undefined) used.add(catalogKey);
    const options = {
      monitored: monitoredOf(deps, catalogKey, record),
      ...(record?.qualityProfileId === null || record?.qualityProfileId === undefined
        ? {}
        : { qualityProfileId: record.qualityProfileId }),
      ...(record?.rootFolderPath === undefined ? {} : { rootFolderPath: record.rootFolderPath }),
    };
    const base = toSeriesResource(group, options);
    entries.push({
      seriesKey: key,
      resource: record === undefined ? base : { ...base, id: record.id },
      memberIds: group.entries.map((entry) => entry.id),
    });
  }
  for (const record of records) {
    if (used.has(record.catalogKey)) continue;
    entries.push({
      seriesKey: record.subjectId,
      resource: toSeriesRecordResource(record, {
        monitored: monitoredOf(deps, record.catalogKey, record),
      }),
      memberIds: [record.id],
    });
  }
  return entries;
}

function allSeriesResources(deps: CompatIdentityDeps): CompatSeriesResource[] {
  return allSeriesEntries(deps).map((entry) => entry.resource);
}

export function seriesEntryMatches(entry: SeriesEntry, url: URL): boolean {
  const tvdbId = integerParam(url, "tvdbId");
  const tmdbId = integerParam(url, "tmdbId");
  const seriesId = integerParam(url, "seriesId");
  return (
    (tvdbId === undefined || entry.resource.tvdbId === tvdbId) &&
    (tmdbId === undefined || entry.resource.tmdbId === tmdbId) &&
    (seriesId === undefined ||
      entry.resource.id === seriesId ||
      entry.memberIds.includes(seriesId))
  );
}

export function allMovieResources(deps: CompatIdentityDeps): CompatMovieResource[] {
  const groups = groupLibrary(collect(deps, "movie"));
  const records = selectCompatTitles("movie");
  const recordByKey = new Map(records.map((record) => [record.catalogKey, record] as const));
  const used = new Set<string>();
  const resources: CompatMovieResource[] = [];
  for (const group of groups) {
    const primary = group.entries[0];
    if (primary === undefined) continue;
    const catalogKey = catalogKeyOf("movie", primary.subjectKind, primary.subjectId);
    const record = recordByKey.get(catalogKey);
    if (record !== undefined) used.add(catalogKey);
    const options = {
      monitored: monitoredOf(deps, catalogKey, record),
      ...(record?.qualityProfileId === null || record?.qualityProfileId === undefined
        ? {}
        : { qualityProfileId: record.qualityProfileId }),
      ...(record?.rootFolderPath === undefined ? {} : { rootFolderPath: record.rootFolderPath }),
    };
    const base = toMovieResource(group, options);
    resources.push(record === undefined ? base : { ...base, id: record.id });
  }
  for (const record of records) {
    if (used.has(record.catalogKey)) continue;
    resources.push(
      toMovieRecordResource(record, {
        monitored: monitoredOf(deps, record.catalogKey, record),
      }),
    );
  }
  return resources;
}

export function movieResourceMatches(resource: CompatMovieResource, url: URL): boolean {
  const tmdbId = integerParam(url, "tmdbId");
  const movieId = integerParam(url, "movieId");
  return (
    (tmdbId === undefined || resource.tmdbId === tmdbId) &&
    (movieId === undefined || resource.id === movieId)
  );
}

function optionalYear(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1800 || value > 2200) {
    throw new HttpError(400, "year must be an integer between 1800 and 2200");
  }
  return value;
}

function optionalPositiveInt(
  value: unknown,
  field: string,
  fallback: number,
): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new HttpError(400, `${field} must be a positive integer`);
  }
  return value;
}

function optionalStringField(value: unknown, field: string): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new HttpError(400, `${field} must be a string`);
  return value.trim();
}

function writeCompatIdentity(
  _deps: CompatIdentityDeps,
  input: {
    readonly catalogKey: string;
    readonly mediaType: "tv" | "movie";
    readonly subjectKind: string;
    readonly subjectId: string;
    readonly title: string;
    readonly monitored: boolean;
    readonly year: number | null;
    readonly qualityProfileId: number;
    readonly rootFolderPath: string;
    readonly at: string;
  },
): { readonly record: CompatTitleRecord; readonly created: boolean } {
  const current = selectSubjectPolicy(input.catalogKey);
  const next = applyPolicyUpdate(
    current,
    {
      catalogKey: input.catalogKey,
      mediaType: input.mediaType,
      subjectKind: input.subjectKind,
      subjectId: input.subjectId,
    },
    {
      tracking: input.monitored ? "all" : "owned",
      origin: "manual",
      reason: current?.reason ?? "compat API create",
    },
    COMPAT_ACTOR,
    input.at,
  );
  writeSubjectPolicy(next);

  const existing = selectSubjectMetadataByKey(input.catalogKey);
  const providerParts = input.subjectId.split(":");
  const provider = existing?.provider ?? providerParts[0] ?? null;
  const providerId = existing?.providerId ?? (providerParts.length > 1 ? providerParts.slice(1).join(":") : null);
  const metadata: SubjectMetadataRecord = {
    catalogKey: input.catalogKey,
    mediaType: input.mediaType,
    subjectKind: input.subjectKind,
    subjectId: input.subjectId,
    name: input.title,
    sortName: existing?.sortName ?? input.title.toLowerCase(),
    year: input.year ?? existing?.year ?? null,
    overview: existing?.overview ?? null,
    provider,
    providerId,
    poster: existing?.poster ?? null,
    backdrop: existing?.backdrop ?? null,
    details: existing?.details ?? null,
    artwork: existing?.artwork ?? [],
    localNfoPath: existing?.localNfoPath ?? null,
    localArt: existing?.localArt ?? [],
    provenance: { ...(existing?.provenance ?? {}), compat: "create" },
    state: existing?.state ?? "local",
    fetchedAt: existing?.fetchedAt ?? null,
    updatedAt: input.at,
  };
  writeSubjectMetadata(metadata);

  const written = writeCompatTitle({
    catalogKey: input.catalogKey,
    mediaType: input.mediaType,
    subjectKind: input.subjectKind,
    subjectId: input.subjectId,
    title: input.title,
    monitored: input.monitored,
    qualityProfileId: input.qualityProfileId,
    rootFolderPath: input.rootFolderPath,
    at: input.at,
  });
  appendEvent({
    type: written.created ? EVENT_TYPE.compatTitleCreated : EVENT_TYPE.compatTitleUpdated,
    actor: COMPAT_ACTOR,
    at: input.at,
    mediaType: input.mediaType,
    subjectKind: input.subjectKind,
    subjectId: input.subjectId,
    payload: {
      id: written.record.id,
      catalogKey: input.catalogKey,
      monitored: input.monitored,
    },
  });
  return written;
}

export async function createCompatSeries(
  request: IncomingMessage,
  response: ServerResponse,
  deps: CompatIdentityDeps,
): Promise<void> {
  const body = objectBody(await readJson(request));
  const title = requireText(body.title, "title");
  const tvdbId =
    typeof body.tvdbId === "number" && Number.isSafeInteger(body.tvdbId) && body.tvdbId > 0
      ? body.tvdbId
      : null;
  const tmdbId =
    typeof body.tmdbId === "number" && Number.isSafeInteger(body.tmdbId) && body.tmdbId > 0
      ? body.tmdbId
      : null;
  if (body.tvdbId !== undefined && tvdbId === null && body.tvdbId !== null) {
    throw new HttpError(400, "tvdbId must be a positive integer");
  }
  if (body.tmdbId !== undefined && tmdbId === null && body.tmdbId !== null) {
    throw new HttpError(400, "tmdbId must be a positive integer");
  }
  if (tvdbId === null && tmdbId === null) {
    throw new HttpError(400, "tvdbId or tmdbId is required");
  }
  const seriesKey = tvdbId !== null ? `tvdb:${tvdbId}` : `tmdb:${tmdbId}`;
  const monitored = body.monitored !== false;
  const at = isoNow(deps);
  const rootFolderPath =
    optionalStringField(body.rootFolderPath, "rootFolderPath") || deps.roots()[0]?.path || "";
  const qualityProfileId = optionalPositiveInt(
    body.qualityProfileId,
    "qualityProfileId",
    qualityProfileIdFor("tv"),
  );
  const year = optionalYear(body.year);
  const catalogKey = catalogKeyOf("tv", "series", seriesKey);
  const written = writeCompatIdentity(deps, {
    catalogKey,
    mediaType: "tv",
    subjectKind: "series",
    subjectId: seriesKey,
    title,
    monitored,
    year,
    qualityProfileId,
    rootFolderPath,
    at,
  });
  const resource =
    allSeriesResources(deps).find((candidate) => candidate.id === written.record.id) ??
    toSeriesRecordResource(written.record);
  send(response, written.created ? 201 : 200, resource);
}

export async function createCompatMovie(
  request: IncomingMessage,
  response: ServerResponse,
  deps: CompatIdentityDeps,
): Promise<void> {
  const body = objectBody(await readJson(request));
  const title = requireText(body.title, "title");
  const tmdbId =
    typeof body.tmdbId === "number" && Number.isSafeInteger(body.tmdbId) && body.tmdbId > 0
      ? body.tmdbId
      : null;
  if (body.tmdbId !== undefined && tmdbId === null && body.tmdbId !== null) {
    throw new HttpError(400, "tmdbId must be a positive integer");
  }
  const imdbId =
    typeof body.imdbId === "string" && /^tt\d{5,}$/i.test(body.imdbId.trim())
      ? body.imdbId.trim().toLowerCase()
      : null;
  if (body.imdbId !== undefined && imdbId === null && body.imdbId !== null) {
    throw new HttpError(400, "imdbId must be an IMDb id such as tt0133093");
  }
  if (tmdbId === null && imdbId === null) {
    throw new HttpError(400, "tmdbId or imdbId is required");
  }
  const subjectId = tmdbId !== null ? `tmdb:${tmdbId}` : `imdb:${imdbId}`;
  const monitored = body.monitored !== false;
  const at = isoNow(deps);
  const rootFolderPath =
    optionalStringField(body.rootFolderPath, "rootFolderPath") || deps.roots()[0]?.path || "";
  const qualityProfileId = optionalPositiveInt(
    body.qualityProfileId,
    "qualityProfileId",
    qualityProfileIdFor("movie"),
  );
  const year = optionalYear(body.year);
  const catalogKey = catalogKeyOf("movie", "movie", subjectId);
  const written = writeCompatIdentity(deps, {
    catalogKey,
    mediaType: "movie",
    subjectKind: "movie",
    subjectId,
    title,
    monitored,
    year,
    qualityProfileId,
    rootFolderPath,
    at,
  });

  if (monitored) {
    const owned = collect(deps, "movie").some((entry) => entry.subjectId === subjectId);
    if (!owned) {
      try {
        deps.wanted?.add?.(
          {
            domainId: MOVIE_FEATURE_DOMAIN_ID,
            mediaType: "movie",
            subjectKind: "movie",
            subjectId,
            subjectName: title,
            state: WANTED_STATE.wanted,
            reason: "compat create",
            at,
          },
          COMPAT_ACTOR,
        );
      } catch (error) {
        if (error instanceof WantedCapError) {
          throw new HttpError(409, error.message, {
            code: "wanted-cap",
            refusals: error.refusals,
          });
        }
        throw error;
      }
    }
  }

  const resource =
    allMovieResources(deps).find((candidate) => candidate.id === written.record.id) ??
    toMovieRecordResource(written.record);
  send(response, written.created ? 201 : 200, resource);
}

export interface BuiltEpisode extends EpisodeResource {
  readonly seriesKey: string;
  readonly episodeKey: string;
}

export function builtEpisodes(deps: CompatIdentityDeps): BuiltEpisode[] {
  const seriesByKey = new Map(allSeriesEntries(deps).map((entry) => [entry.seriesKey, entry.resource] as const));
  const wanted = deps.wanted?.list() ?? [];
  const wantedEpisodes = wanted.filter(
    (item) => item.mediaType === "tv" && item.subjectKind === "episode",
  );
  const inventory = episodeInventory(collect(deps, "tv"));
  const byKey = new Map<string, BuiltEpisode>();

  const monitoredFor = (seriesKey: string, episodeKey: string, series: CompatSeriesResource): boolean => {
    const override = overrides.get(seriesKey);
    if (override !== undefined && override.has(episodeKey)) return override.get(episodeKey) === true;
    return series.monitored;
  };

  const overrides = new Map<string, Map<string, boolean>>();
  for (const record of selectCompatEpisodeMonitors()) {
    let map = overrides.get(record.seriesKey);
    if (map === undefined) {
      map = new Map();
      overrides.set(record.seriesKey, map);
    }
    map.set(record.episodeKey, record.monitored);
  }

  const build = (input: {
    readonly seriesKey: string;
    readonly episodeKey: string;
    readonly seasonNumber: number | null;
    readonly episodeNumber: number | null;
    readonly absolute: number | null;
    readonly seasonPack: boolean;
    readonly title: string | null;
    readonly entryIds: readonly number[];
  }): void => {
    const series = seriesByKey.get(input.seriesKey);
    if (series === undefined) return;
    const composite = `${input.seriesKey}\u0000${input.episodeKey}`;
    if (byKey.has(composite)) return;
    byKey.set(
      composite,
      {
        ...toEpisodeResource({
          id: compatEpisodeId(input.seriesKey, input.episodeKey),
          seriesId: series.id,
          tvdbId: series.tvdbId,
          subjectId: input.episodeKey,
          seasonNumber: input.seasonNumber,
          episodeNumber: input.episodeNumber,
          absolute: input.absolute,
          seasonPack: input.seasonPack,
          title: input.title,
          entryIds: input.entryIds,
          monitored: monitoredFor(input.seriesKey, input.episodeKey, series),
        }),
        seriesKey: input.seriesKey,
        episodeKey: input.episodeKey,
      },
    );
  };

  for (const entry of inventory) {
    build({
      seriesKey: entry.seriesKey,
      episodeKey: entry.subjectId,
      seasonNumber: entry.seasonNumber,
      episodeNumber: entry.episodeNumber,
      absolute: entry.absolute,
      seasonPack: entry.seasonPack,
      title: null,
      entryIds: entry.entryIds,
    });
  }

  for (const item of wantedEpisodes) {
    const parsed = parseTvSubjectId(item.subjectId);
    if (parsed === null) continue;
    const coordinateParts: readonly {
      readonly episodeKey: string;
      readonly seasonNumber: number | null;
      readonly episodeNumber: number | null;
      readonly absolute: number | null;
      readonly seasonPack: boolean;
    }[] =
      parsed.absolute !== null
        ? [{
            episodeKey: `${parsed.seriesKey}:absolute-${parsed.absolute}`,
            seasonNumber: null,
            episodeNumber: null,
            absolute: parsed.absolute,
            seasonPack: false,
          }]
        : parsed.seasonNumber === null
          ? []
          : (parsed.episodes.length > 0 ? parsed.episodes : [null]).map((episodeNumber) => ({
              episodeKey:
                episodeNumber === null
                  ? `${parsed.seriesKey}:s${parsed.seasonNumber}`
                  : `${parsed.seriesKey}:s${parsed.seasonNumber}e${episodeNumber}`,
              seasonNumber: parsed.seasonNumber,
              episodeNumber,
              absolute: null,
              seasonPack: episodeNumber === null,
            }));
    for (const part of coordinateParts) {
      build({
        seriesKey: parsed.seriesKey,
        ...part,
        title: item.subjectName,
        entryIds: [],
      });
    }
  }

  return [...byKey.values()].sort((left, right) => {
    if (left.seriesId !== right.seriesId) return left.seriesId - right.seriesId;
    if (left.seasonNumber !== right.seasonNumber) {
      if (left.seasonNumber === null) return 1;
      if (right.seasonNumber === null) return -1;
      return left.seasonNumber - right.seasonNumber;
    }
    if (left.episodeNumber !== right.episodeNumber) {
      if (left.episodeNumber === null) return 1;
      if (right.episodeNumber === null) return -1;
      return left.episodeNumber - right.episodeNumber;
    }
    return (left.absoluteEpisodeNumber ?? 0) - (right.absoluteEpisodeNumber ?? 0);
  });
}

function seriesKeyForCompatId(deps: CompatIdentityDeps, id: number): string | null {
  const entry = deps.library.get(id);
  if (entry !== null && entry.mediaType === "tv") {
    return parseTvSubjectId(entry.subjectId)?.seriesKey ?? entry.subjectId;
  }
  const title = selectCompatTitleById(id);
  return title?.mediaType === "tv" ? title.subjectId : null;
}

export function episodeListFor(url: URL, deps: CompatIdentityDeps): BuiltEpisode[] {
  let episodes = builtEpisodes(deps);
  const seriesId = integerParam(url, "seriesId");
  if (seriesId !== undefined) {
    const key = seriesKeyForCompatId(deps, seriesId);
    episodes = episodes.filter(
      (entry) =>
        entry.seriesId === seriesId || (key !== null && entry.seriesKey === key),
    );
  }
  const seasonNumber = integerParam(url, "seasonNumber");
  if (seasonNumber !== undefined) {
    episodes = episodes.filter((entry) => entry.seasonNumber === seasonNumber);
  }
  const episodeIdsRaw = url.searchParams.get("episodeIds");
  if (episodeIdsRaw !== null && episodeIdsRaw.trim().length > 0) {
    const ids = new Set<number>();
    for (const part of episodeIdsRaw.split(",")) {
      const value = Number(part.trim());
      if (!Number.isSafeInteger(value) || value < 1) {
        throw new HttpError(400, "episodeIds must be positive integers");
      }
      ids.add(value);
    }
    episodes = episodes.filter((entry) => ids.has(entry.id));
  }
  return episodes;
}

function collect(deps: CompatIdentityDeps, mediaType: MediaType): readonly LibraryEntry[] {
  const rows: LibraryEntry[] = [];
  let offset = 0;
  for (let page = 0; page < COLLECT_MAX_PAGES; page += 1) {
    const result = deps.library.list({
      mediaType,
      limit: COLLECT_PAGE_SIZE,
      offset,
    });
    rows.push(...result.entries);
    if (result.entries.length < result.limit) return rows;
    offset += result.limit;
  }
  deps.logger.warn("the compat list stopped at its page cap", {
    mediaType,
    returned: rows.length,
    pages: COLLECT_MAX_PAGES,
  });
  return rows;
}
