/**
 * Resolving subtitle targets and the catalog identifiers that describe them.
 */

import { catalogIdentityOf, catalogKeyOf, tvSeriesKeyOf } from "../../library/catalog.js";
import { episodeCoordinatesFromFile } from "../../library/episode-files.js";
import { isVideoPath } from "../../import/guard.js";
import { libraryRootFor } from "../../media/index.js";
import { selectLibraryRowByPath } from "../../persist/library.js";
import {
  selectCatalogGroups,
  selectLibraryFilePaths,
  selectSubjectAliases,
  selectSubjectMetadataByKey,
} from "../../persist/metadata.js";
import type { Settings } from "../../settings/specs.js";
import type { SubtitleFetchOptions, SubtitleTarget } from "./types.js";

function idsForCatalog(catalogKey: string, fallbackTitle: string, fallbackYear: number | null): {
  readonly title: string;
  readonly year: number | null;
  readonly imdbId: string | null;
  readonly tmdbId: string | null;
  readonly tvdbId: string | null;
} {
  const metadata = selectSubjectMetadataByKey(catalogKey);
  const aliases = selectSubjectAliases(catalogKey);
  const fromAlias = (provider: string): string | null =>
    aliases.find((alias) => alias.provider === provider)?.providerId ?? null;
  return {
    title: metadata?.name.trim() || fallbackTitle,
    year: metadata?.year ?? fallbackYear,
    imdbId: metadata?.details?.imdbId ?? fromAlias("imdb"),
    tmdbId:
      metadata?.provider === "tmdb"
        ? metadata.providerId
        : fromAlias("tmdb"),
    tvdbId: metadata?.details?.tvdbId ?? fromAlias("tvdb"),
  };
}

function filesForGroup(group: { readonly mediaType: string; readonly subjectKind: string; readonly subjectId: string }): string[] {
  if (group.mediaType === "tv") {
    const pageSize = 500;
    const all: string[] = [];
    for (let offset = 0; ; offset += pageSize) {
      const page = selectLibraryFilePaths({
        mediaType: "tv",
        subjectKind: "episode",
        subjectId: tvSeriesKeyOf(group.subjectId),
        limit: pageSize,
        offset,
      });
      all.push(...page);
      if (page.length < pageSize) break;
    }
    return all;
  }
  return selectLibraryFilePaths({
    mediaType: "movie",
    subjectKind: group.subjectKind,
    subjectId: group.subjectId,
    limit: 500,
  });
}

export function collectSubtitleTargets(
  options: Pick<SubtitleFetchOptions, "catalogKeys" | "mediaPaths" | "mediaType" | "limit" | "offset">,
  settings: Settings,
): SubtitleTarget[] {
  const targets: SubtitleTarget[] = [];
  const rootFor = (mediaType: "movie" | "tv"): string => libraryRootFor(mediaType, settings);
  const seenFiles = new Set<string>();
  const seenSeries = new Set<string>();
  const addFile = (
    catalogKey: string,
    mediaType: "movie" | "tv",
    title: string,
    year: number | null,
    ids: { imdbId: string | null; tmdbId: string | null; tvdbId: string | null },
    filePath: string,
  ): void => {
    if (!isVideoPath(filePath)) return;
    if (seenFiles.has(filePath)) return;
    seenFiles.add(filePath);
    const coordinates = mediaType === "tv" ? episodeCoordinatesFromFile(filePath) : null;
    targets.push({
      catalogKey,
      mediaType,
      title,
      year,
      imdbId: ids.imdbId,
      tmdbId: ids.tmdbId,
      tvdbId: ids.tvdbId,
      season: coordinates?.seasonNumber ?? null,
      episode: coordinates?.episodeNumber ?? null,
      mediaPath: filePath,
      libraryRoot: rootFor(mediaType),
    });
  };

  const mediaPaths = options.mediaPaths === undefined ? null : new Set(options.mediaPaths);
  if (mediaPaths !== null) {
    for (const filePath of mediaPaths) {
      const row = selectLibraryRowByPath(filePath);
      if (row === undefined) continue;
      if (row.media_type !== "movie" && row.media_type !== "tv") continue;
      if (options.mediaType !== undefined && row.media_type !== options.mediaType) continue;
      const catalogKey = catalogKeyOf(row.media_type, row.subject_kind, row.subject_id);
      if (options.catalogKeys !== undefined && !options.catalogKeys.includes(catalogKey)) continue;
      const ids = idsForCatalog(catalogKey, row.subject_name, null);
      addFile(
        catalogKey,
        row.media_type,
        ids.title,
        ids.year,
        ids,
        filePath,
      );
    }
  } else {
    const groups = selectCatalogGroups(options.mediaType).filter((group) => group.fileCount > 0);
    for (const group of groups) {
      if (group.mediaType !== "movie" && group.mediaType !== "tv") continue;
      const catalogKey = catalogKeyOf(group.mediaType, group.subjectKind, group.subjectId);
      if (options.catalogKeys !== undefined && !options.catalogKeys.includes(catalogKey)) continue;
      if (group.mediaType === "tv") {
        // Every episode is its own catalog group, but all of them resolve to the
        // same series file list; walk each series once or one file repeats once
        // per episode group and fills the whole run.
        if (seenSeries.has(catalogKey)) continue;
        seenSeries.add(catalogKey);
      }
      const ids = idsForCatalog(catalogKey, group.subjectName, null);
      for (const filePath of filesForGroup({
        mediaType: group.mediaType,
        subjectKind: group.subjectKind,
        subjectId: group.subjectId,
      })) {
        addFile(catalogKey, group.mediaType, ids.title, ids.year, ids, filePath);
      }
    }
  }

  const offset = Math.max(0, Math.trunc(options.offset ?? 0));
  const limit = options.limit === undefined ? undefined : Math.max(1, Math.trunc(options.limit));
  const ordered = targets.sort((left, right) => {
    if (left.mediaPath !== right.mediaPath) return right.mediaPath.localeCompare(left.mediaPath);
    return left.catalogKey.localeCompare(right.catalogKey);
  });
  return limit === undefined ? ordered.slice(offset) : ordered.slice(offset, offset + limit);
}

export function subtitleCatalogKeyOf(mediaPath: string): string | null {
  const row = selectLibraryRowByPath(mediaPath);
  if (row === undefined) return null;
  if (row.media_type !== "movie" && row.media_type !== "tv") return null;
  return catalogKeyOf(row.media_type, row.subject_kind, row.subject_id);
}

export function subtitleTargetFromCatalogKey(catalogKey: string): { mediaType: "movie" | "tv"; subjectId: string } | null {
  try {
    const identity = catalogIdentityOf(catalogKey);
    if (identity.mediaType !== "movie" && identity.mediaType !== "tv") return null;
    return { mediaType: identity.mediaType, subjectId: identity.subjectId };
  } catch {
    return null;
  }
}
