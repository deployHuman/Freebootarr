/**
 * The extra projection the v3 routes need on top of `@freebootarr/core`.
 *
 * The core projections in `compat/projection.ts` are pure and know one library
 * row at a time. Seerr needs two things that cannot be answered one row at a
 * time: an external identity on the resource, and a `seasons` list whose
 * counters describe the episodes this record actually holds. Both are derived
 * here, from the same `LibraryEntry` the core projection takes — nothing in
 * this file reads a database, the clock or a setting except the root-folder
 * helper, which takes the resolved path as an argument.
 *
 * ## Where an external identity comes from
 *
 * Nothing on `LibraryEntry` is named `tmdbId` or `tvdbId`. The identity we do
 * hold is the decision's subject id, and the wanted domains define its shape:
 *
 * - TV: `${seriesKey}:${coordinates}`, e.g. `tvdb:81189:s01e02` — the series
 *   key is the provider identity the source named, and the coordinates are the
 *   episode the row is evidence for.
 * - Movie: the provider id itself, e.g. `tmdb:603`, or a title/year slug when
 *   no provider id was available.
 *
 * So an identity is projected **only when the subject spells one with its
 * provider prefix**. A bare number is deliberately not asserted to be a TMDB
 * id: `movieIdentify` falls back to a slug of the title, so a film called
 * `1917` produces the subject id `1917`, and reading that as TMDB id 1917
 * would point a client at a different film. That is the exact plausible lie
 * this surface must not make. `hasExternalId` reports whether an identity was
 * found, so a consumer can tell "not carried" from "unknown".
 *
 * Seasons are the same rule: a coordinate that was recorded becomes a season
 * entry, and nothing else does. An `absolute-N` episode has no season and
 * contributes to the series totals without inventing a season 0.
 */

import fs from "node:fs";

import type {
  CompatTitleRecord,
  EpisodeResource,
  LibraryEntry,
  MediaType,
  MovieResource,
  RootFolderResource,
  SeriesResource,
  SeriesSeasonResource,
  SeriesStatisticsResource,
} from "@freebootarr/core";
import {
  parseTvSubjectId,
  qualityProfileIdFor,
  toMovie,
  toSeries,
  type CompatMediaOptions,
} from "@freebootarr/core";

/** A provider identity the subject explicitly carried. */
export interface ExternalIdentity {
  readonly tvdbId: number | null;
  readonly tmdbId: number | null;
  readonly imdbId: string | null;
  /** The grouping key (`tvdb:81189`), or null when the subject carries no identity. */
  readonly key: string | null;
  readonly hasExternalId: boolean;
}

const NO_IDENTITY: ExternalIdentity = Object.freeze({
  tvdbId: null,
  tmdbId: null,
  imdbId: null,
  key: null,
  hasExternalId: false,
});

/** The episode coordinates a TV subject id may carry. */
export interface ParsedTvSubject {
  /** The series identity, without the episode coordinates. */
  readonly seriesKey: string;
  readonly seasonNumber: number | null;
  readonly episodes: readonly number[];
  /** Absolute numbering, when the subject used it instead of season+episode. */
  readonly absolute: number | null;
  readonly seasonPack: boolean;
}

const PROVIDER_ID = /^(tvdb|tmdb|imdb):(.+)$/i;
const IMDB_ID = /^tt\d{5,}$/i;

function positiveId(value: string): number | null {
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/**
 * The identity a subject id spells with a provider prefix.
 *
 * `tmdb:603`, `tvdb:81189` and `imdb:tt0133093` are accepted; anything else is
 * no identity rather than a guess.
 */
export function externalIdentityOf(subjectKey: string): ExternalIdentity {
  const match = PROVIDER_ID.exec(subjectKey.trim());
  if (match === null) return NO_IDENTITY;
  const provider = match[1]?.toLowerCase();
  const value = match[2] ?? "";
  if (provider === "imdb") {
    return IMDB_ID.test(value)
      ? { ...NO_IDENTITY, imdbId: value.toLowerCase(), key: `imdb:${value.toLowerCase()}`, hasExternalId: true }
      : NO_IDENTITY;
  }
  const id = positiveId(value);
  if (id === null) return NO_IDENTITY;
  return provider === "tvdb"
    ? { ...NO_IDENTITY, tvdbId: id, key: `tvdb:${id}`, hasExternalId: true }
    : { ...NO_IDENTITY, tmdbId: id, key: `tmdb:${id}`, hasExternalId: true };
}

/** Split a TV subject id into its series identity and its episode coordinates. */
export function parseTvSubject(subjectId: string): ParsedTvSubject {
  const parsed = parseTvSubjectId(subjectId);
  if (parsed === null) {
    return {
      seriesKey: subjectId.trim(),
      seasonNumber: null,
      episodes: [],
      absolute: null,
      seasonPack: false,
    };
  }
  return {
    seriesKey: parsed.seriesKey,
    seasonNumber: parsed.seasonNumber,
    episodes: parsed.episodes,
    absolute: parsed.absolute,
    seasonPack: parsed.seasonPack,
  };
}

function identityOf(entry: LibraryEntry): ExternalIdentity {
  if (entry.mediaType === "tv") {
    return externalIdentityOf(parseTvSubject(entry.subjectId).seriesKey);
  }
  return externalIdentityOf(entry.subjectId);
}

/**
 * One resource's worth of library rows.
 *
 * Rows are grouped by an external identity only: a show with two placed
 * episodes and a `tvdb:` series key becomes one series resource, while rows
 * that carry no identity stay one resource each. Grouping by title would match
 * two different shows with the same name, which is the mistake the core
 * projection refuses for exactly the same reason.
 */
export interface LibraryGroup {
  /** The v3 resource id: the smallest row id in the group, stable as rows are added. */
  readonly id: number;
  readonly mediaType: MediaType;
  readonly entries: readonly LibraryEntry[];
  readonly identity: ExternalIdentity;
  /** Seasons derived from the coordinates actually present; empty for non-TV. */
  readonly seasons: readonly SeriesSeasonResource[];
}

export function groupLibrary(entries: readonly LibraryEntry[]): readonly LibraryGroup[] {
  const buckets = new Map<string, LibraryEntry[]>();
  for (const entry of entries) {
    const identity = identityOf(entry);
    const key =
      identity.key === null ? `row:${entry.id}` : `${entry.mediaType}:${identity.key}`;
    const bucket = buckets.get(key);
    if (bucket === undefined) buckets.set(key, [entry]);
    else bucket.push(entry);
  }

  const groups: LibraryGroup[] = [];
  for (const bucket of buckets.values()) {
    const sorted = [...bucket].sort((left, right) => left.id - right.id);
    const primary = sorted[0];
    if (primary === undefined) continue;
    groups.push({
      id: primary.id,
      mediaType: primary.mediaType,
      entries: sorted,
      identity: identityOf(primary),
      seasons: primary.mediaType === "tv" ? seasonsOf(sorted) : [],
    });
  }
  // The map preserves the order the library returned: newest first in the real
  // store, so the list reads in the same order as `/api/library`.
  return groups;
}

interface SeasonAccumulator {
  files: number;
  sizeBytes: number;
  readonly episodes: Set<number>;
  packs: number;
}

function seasonsOf(entries: readonly LibraryEntry[]): readonly SeriesSeasonResource[] {
  const seasons = new Map<number, SeasonAccumulator>();
  for (const entry of entries) {
    const parsed = parseTvSubject(entry.subjectId);
    if (parsed.seasonNumber === null) continue;
    let season = seasons.get(parsed.seasonNumber);
    if (season === undefined) {
      season = { files: 0, sizeBytes: 0, episodes: new Set<number>(), packs: 0 };
      seasons.set(parsed.seasonNumber, season);
    }
    // One library row is one placed file; its episode list is what that file
    // covers, so a season pack counts one file and several episodes. A
    // whole-season marker with no numbers still counts as one covered episode
    // rather than disappearing from the totals.
    season.files += 1;
    season.sizeBytes += entry.sizeBytes;
    if (parsed.seasonPack) season.packs += 1;
    for (const episode of parsed.episodes) season.episodes.add(episode);
  }

  return [...seasons.entries()]
    .sort(([left], [right]) => left - right)
    .map(([seasonNumber, season]) => ({
      seasonNumber,
      monitored: false,
      statistics: {
        seasonCount: 1,
        episodeFileCount: season.files,
        episodeCount: Math.max(season.episodes.size, season.packs),
        // The only total we hold is the episodes present; claiming to know how
        // many the show contains would be a guess the client cannot check.
        totalEpisodeCount: Math.max(season.episodes.size, season.packs),
        sizeOnDisk: season.sizeBytes,
        percentOfEpisodes: 100,
      },
    }));
}

function seriesStatistics(
  entries: readonly LibraryEntry[],
  seasons: readonly SeriesSeasonResource[],
): SeriesStatisticsResource {
  let episodeCount = 0;
  let sizeOnDisk = 0;
  for (const entry of entries) {
    const parsed = parseTvSubject(entry.subjectId);
    episodeCount += Math.max(1, parsed.episodes.length);
    sizeOnDisk += entry.sizeBytes;
  }
  return {
    seasonCount: seasons.length,
    episodeFileCount: entries.length,
    episodeCount,
    totalEpisodeCount: episodeCount,
    sizeOnDisk,
    percentOfEpisodes: 100,
  };
}

/** A series resource plus the two fields this surface derives beyond the core type. */
export interface CompatSeriesResource extends SeriesResource {
  /** Present in Sonarr's DTO; carried when the subject spelled a TMDB identity. */
  readonly tmdbId: number | null;
  /** Whether an external identity was projected, so a null id is not ambiguous. */
  readonly hasExternalId: boolean;
}

/** A movie resource plus the identity flag, for the same reason. */
export interface CompatMovieResource extends MovieResource {
  readonly hasExternalId: boolean;
}

function earliestRecorded(entries: readonly LibraryEntry[]): string {
  let earliest = entries[0]?.recordedAt ?? "";
  for (const entry of entries) {
    if (entry.recordedAt < earliest) earliest = entry.recordedAt;
  }
  return earliest;
}

/**
 * One group becomes one series resource.
 *
 * The per-file counts the core projection reports are replaced with the group's
 * totals, and `seasons` is the list built above. Everything the core projection
 * sets from the primary row (path, profile id, `added` fallbacks) is kept.
 */
export function toSeriesResource(
  group: LibraryGroup,
  options: CompatMediaOptions = {},
): CompatSeriesResource {
  const primary = group.entries[0];
  if (primary === undefined) throw new TypeError("a library group cannot be empty");
  const base = toSeries(primary, options);
  return {
    ...base,
    id: group.id,
    seasons: group.seasons,
    statistics: seriesStatistics(group.entries, group.seasons),
    added: earliestRecorded(group.entries),
    sizeOnDisk: group.entries.reduce((total, entry) => total + entry.sizeBytes, 0),
    tvdbId: group.identity.tvdbId,
    tmdbId: group.identity.tmdbId,
    imdbId: group.identity.imdbId,
    hasExternalId: group.identity.hasExternalId,
  };
}

/** One group becomes one movie resource; a second edition collapses into the same id. */
export function toMovieResource(
  group: LibraryGroup,
  options: CompatMediaOptions = {},
): CompatMovieResource {
  const primary = group.entries[0];
  if (primary === undefined) throw new TypeError("a library group cannot be empty");
  const base = toMovie(primary, options);
  return {
    ...base,
    id: group.id,
    sizeOnDisk: group.entries.reduce((total, entry) => total + entry.sizeBytes, 0),
    tmdbId: group.identity.tmdbId,
    imdbId: group.identity.imdbId,
    hasExternalId: group.identity.hasExternalId,
  };
}

function slugOfTitle(title: string, id: number): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length === 0 ? `title-${id}` : `${slug}-${id}`;
}

function emptyStatistics(): SeriesStatisticsResource {
  return {
    seasonCount: 0,
    episodeFileCount: 0,
    episodeCount: 0,
    totalEpisodeCount: 0,
    sizeOnDisk: 0,
    percentOfEpisodes: 0,
  };
}

/** A monitored title created through the compat API, before any file exists. */
export function toSeriesRecordResource(
  record: CompatTitleRecord,
  options: CompatMediaOptions = {},
): CompatSeriesResource {
  const identity = externalIdentityOf(record.subjectId);
  return {
    id: record.id,
    title: record.title,
    sortTitle: record.title.toLowerCase(),
    status: "unknown",
    overview: null,
    network: null,
    images: [],
    seasons: [],
    statistics: emptyStatistics(),
    year: null,
    path: "",
    qualityProfileId: options.qualityProfileId ?? record.qualityProfileId ?? qualityProfileIdFor("tv"),
    monitored: options.monitored ?? record.monitored,
    seasonFolder: false,
    runtime: null,
    tvdbId: identity.tvdbId,
    tvMazeId: null,
    imdbId: identity.imdbId,
    titleSlug: slugOfTitle(record.title, record.id),
    rootFolderPath: options.rootFolderPath ?? record.rootFolderPath,
    genres: [],
    tags: [],
    added: record.addedAt,
    hasFile: false,
    sizeOnDisk: 0,
    tmdbId: identity.tmdbId,
    hasExternalId: identity.hasExternalId,
  };
}

/** A movie created through the compat API, before any file exists. */
export function toMovieRecordResource(
  record: CompatTitleRecord,
  options: CompatMediaOptions = {},
): CompatMovieResource {
  const identity = externalIdentityOf(record.subjectId);
  return {
    id: record.id,
    title: record.title,
    originalTitle: record.title,
    sortTitle: record.title.toLowerCase(),
    status: "unknown",
    overview: null,
    images: [],
    year: null,
    path: "",
    qualityProfileId: options.qualityProfileId ?? record.qualityProfileId ?? qualityProfileIdFor("movie"),
    monitored: options.monitored ?? record.monitored,
    isAvailable: false,
    hasFile: false,
    sizeOnDisk: 0,
    tmdbId: identity.tmdbId,
    imdbId: identity.imdbId,
    titleSlug: slugOfTitle(record.title, record.id),
    rootFolderPath: options.rootFolderPath ?? record.rootFolderPath,
    genres: [],
    tags: [],
    added: record.addedAt,
    hasExternalId: identity.hasExternalId,
  };
}

/**
 * The configured library root, as a v3 root folder.
 *
 * `import.library_root` is the target boundary the importer enforces, so it is
 * the one folder a v3 client could place a title inside; `import.download_root`
 * is a source and is deliberately not offered as a root. Blank means unset and
 * answers an empty list, never an error object — Seerr's Add-Server form treats
 * a failed root folder call as a failed server.
 *
 * Free space comes from `statfs` when the path is a readable directory. A path
 * that is configured but missing stays in the list with `accessible: false` and
 * null counters: the root is a fact the operator set, its state is a fact the
 * file system reports.
 */
export function rootFoldersFromSettings(libraryRoot: string): readonly RootFolderResource[] {
  const path = libraryRoot.trim();
  if (path.length === 0) return [];

  let accessible = false;
  let freeSpace: number | null = null;
  let totalSpace: number | null = null;
  try {
    if (fs.statSync(path).isDirectory()) {
      accessible = true;
      const stats = fs.statfsSync(path);
      const blockSize = Number(stats.bsize);
      const free = Number(stats.bavail) * blockSize;
      const total = Number(stats.blocks) * blockSize;
      if (Number.isFinite(free)) freeSpace = free;
      if (Number.isFinite(total)) totalSpace = total;
    }
  } catch {
    // Missing, unreadable or not a directory: the root is still configured.
  }

  return [
    {
      id: 1,
      path,
      accessible,
      freeSpace,
      totalSpace,
      unmappedFolders: [],
    },
  ];
}

export interface CompatEpisodeInput {
  readonly id: number;
  readonly seriesId: number;
  readonly tvdbId: number | null;
  readonly subjectId: string;
  readonly seasonNumber: number | null;
  readonly episodeNumber: number | null;
  readonly absolute: number | null;
  readonly seasonPack: boolean;
  readonly title: string | null;
  readonly entryIds: readonly number[];
  readonly monitored: boolean;
}

/** Build one v3 episode resource from an inventory entry or a wanted item. */
export function toEpisodeResource(input: CompatEpisodeInput): EpisodeResource {
  return {
    id: input.id,
    seriesId: input.seriesId,
    tvdbId: input.tvdbId,
    seasonNumber: input.seasonNumber,
    episodeNumber: input.episodeNumber,
    absoluteEpisodeNumber: input.absolute,
    title: input.title,
    airDate: null,
    hasFile: input.entryIds.length > 0,
    monitored: input.monitored,
    episodeFileId: input.entryIds.length === 0 ? null : (input.entryIds[0] ?? null),
    unverifiedSceneNumbering: false,
    sceneSeasonNumber: input.seasonPack ? null : input.seasonNumber,
    sceneAbsoluteEpisodeNumber: null,
  };
}
