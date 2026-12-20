/**
 * Library metadata refresh and write composition.
 *
 * One composition serves the HTTP routes, post-import enrichment and the
 * scheduled metadata-refresh job: the same subject walk, screen provider,
 * artwork client and file writer, so a background run and a person's click
 * cannot drift apart.
 */

import {
  CONFIG,
  CoverArtArchive,
  TmdbProvider,
  catalogIdentityOf,
  catalogKeyOf,
  createScreenMetadataService,
  effectiveSettings,
  insertMetadataCandidates,
  libraryRootFor,
  mediaMetadataLayout,
  refreshMetadata,
  refreshSubjectsFromGroups,
  selectCatalogGroups,
  selectLibraryFilePaths,
  selectSubjectAliases,
  selectSubjectMetadataByKey,
  tvSeriesKeyOf,
  writeLibraryMetadata,
  writeSubjectAlias,
  writeSubjectMetadata,
  type CatalogGroup,
  type MetadataRefreshDeps,
  type MetadataRefreshLocalReaders,
  type MetadataRefreshOptions,
  type MetadataRefreshReport,
  type MetadataRefreshSubject,
  type MetadataWriteDeps,
  type MetadataWriteOptions,
  type MetadataWriteReport,
  type MediaType,
  type ScreenEpisode,
  type ScreenMetadataService,
} from "@freebootarr/core";

import { defaultMetadataDeps, type MetadataDeps } from "./metadata.js";

export interface MetadataRefreshWriteCounts {
  readonly scanned: number;
  readonly written: number;
  readonly skipped: number;
  readonly refused: number;
  readonly failed: number;
}

export interface MetadataRefreshWriteSummary extends MetadataRefreshWriteCounts {
  readonly enabled: boolean;
  readonly pages: number;
  readonly complete: boolean;
  readonly nextOffset: number | null;
}

export interface MetadataRefreshWriteProgress {
  readonly counts: MetadataRefreshWriteCounts;
  readonly pages: number;
}

export interface MetadataRefreshWriteResult extends MetadataRefreshWriteProgress {
  readonly complete: boolean;
  readonly nextOffset: number | null;
  readonly aborted: boolean;
}

export interface WriteMetadataPagesOptions {
  readonly limit: number;
  readonly actor: string;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: MetadataRefreshWriteProgress) => void;
}

/**
 * Page the library writer until the catalogue is covered or the caller leaves.
 * Shared by the HTTP refresh route and the scheduled job so the two runs write
 * the same titles with the same limits and the same cancellation behaviour.
 */
export async function writeMetadataPages(
  write: (options: MetadataWriteOptions) => Promise<MetadataWriteReport>,
  options: WriteMetadataPagesOptions,
): Promise<MetadataRefreshWriteResult> {
  const counts = { scanned: 0, written: 0, skipped: 0, refused: 0, failed: 0 };
  const aborted = (): boolean => options.signal?.aborted === true;
  let offset = 0;
  let pages = 0;
  if (aborted()) {
    return { counts, pages, complete: false, nextOffset: offset, aborted: true };
  }
  options.onProgress?.({ counts: { ...counts }, pages });
  for (;;) {
    const page = await write({
      dryRun: false,
      confirm: true,
      includeArtwork: true,
      limit: options.limit,
      offset,
      actor: options.actor,
    });
    pages += 1;
    counts.scanned += page.scanned;
    counts.written += page.written;
    counts.skipped += page.skipped;
    counts.refused += page.refused;
    counts.failed += page.failed;
    options.onProgress?.({ counts: { ...counts }, pages });
    if (page.complete || page.nextOffset === null) {
      return { counts, pages, complete: true, nextOffset: null, aborted: false };
    }
    offset = page.nextOffset;
    if (aborted()) {
      return { counts, pages, complete: false, nextOffset: offset, aborted: true };
    }
  }
}

export interface LibraryMetadataCompositionOptions {
  readonly metadata?: MetadataDeps;
  readonly coverArt?: { hasFront(releaseId: string): Promise<boolean> } | null;
  readonly now?: () => string;
  /** Local metadata readers; absent leaves the core defaults. */
  readonly local?: MetadataRefreshLocalReaders;
}

export interface SeriesEpisodeListing {
  readonly episodesBySeason: ReadonlyMap<number, readonly ScreenEpisode[]>;
  /** Seasons the provider could not answer for; planning skips those. */
  readonly failedSeasons: readonly number[];
}

export interface LibraryMetadataComposition {
  readonly metadata: MetadataDeps;
  readonly coverArt: { hasFront(releaseId: string): Promise<boolean> } | null;
  readonly screen: () => ScreenMetadataService | null;
  readonly refresh: (options: MetadataRefreshOptions) => Promise<MetadataRefreshReport>;
  /** Refresh only these catalog keys through the same walk as `refresh`. */
  readonly refreshKeys: (
    options: MetadataRefreshOptions & { readonly catalogKeys: readonly string[] },
  ) => Promise<MetadataRefreshReport>;
  /**
   * Force-refresh selected TV series. A policy-only show has no placed file, so
   * the normal group walk cannot reach it; this path builds its subject from
   * the policy's catalog key instead.
   */
  readonly refreshSeries: (
    catalogKeys: readonly string[],
    options?: { readonly signal?: AbortSignal },
  ) => Promise<MetadataRefreshReport>;
  /**
   * Episode lists for named seasons. They are fetched without storing them in
   * the metadata cache, so a one-off missing-episode scan does not grow every
   * subject record with hundreds of episode rows.
   */
  readonly episodesForSeries: (input: {
    readonly providerId: string;
    readonly seasonNumbers: readonly number[];
    readonly signal?: AbortSignal;
  }) => Promise<SeriesEpisodeListing>;
  readonly write: (options: MetadataWriteOptions) => Promise<MetadataWriteReport>;
  /** Write only these catalog keys through the same writer as `write`. */
  readonly writeKeys: (
    options: MetadataWriteOptions & { readonly catalogKeys: readonly string[] },
  ) => Promise<MetadataWriteReport>;
  /** Distinct catalog subjects a full walk would visit, for progress totals. */
  readonly subjectTotal: (mediaType?: MediaType) => number;
}

function refreshSeriesSubjects(catalogKeys: readonly string[]): MetadataRefreshSubject[] {
  const subjects: MetadataRefreshSubject[] = [];
  const seen = new Set<string>();
  for (const raw of catalogKeys) {
    const key = raw.trim();
    if (key.length === 0 || seen.has(key)) continue;
    seen.add(key);
    let identity: ReturnType<typeof catalogIdentityOf>;
    try {
      identity = catalogIdentityOf(key);
    } catch {
      continue;
    }
    if (identity.mediaType !== "tv") continue;
    const existing = selectSubjectMetadataByKey(key);
    const group = selectCatalogGroups("tv", key).find((entry) => entry.fileCount > 0);
    subjects.push({
      catalogKey: key,
      mediaType: "tv",
      subjectKind: "series",
      subjectId: identity.subjectId,
      name: existing?.name.trim() || identity.subjectId,
      files: group === undefined ? [] : filesForGroup(group),
      lastAddedAt: group?.lastAddedAt ?? existing?.fetchedAt ?? null,
    });
  }
  return subjects;
}

/** Distinct catalog subjects the refresh walk can visit for these groups. */
export function refreshSubjectTotal(
  groups: readonly { readonly mediaType: MediaType; readonly subjectKind: string; readonly subjectId: string }[],
): number {
  const seen = new Set<string>();
  for (const group of groups) {
    seen.add(catalogKeyOf(group.mediaType, group.subjectKind, group.subjectId));
  }
  return seen.size;
}

export function filesForGroup(group: CatalogGroup): readonly string[] {
  if (group.mediaType === "tv") {
    const pageSize = CONFIG.library.metadataFilesPerSubject.default;
    const base = {
      mediaType: "tv" as const,
      subjectKind: "episode",
      subjectId: tvSeriesKeyOf(group.subjectId),
      limit: pageSize,
    };
    if (mediaMetadataLayout("tv", effectiveSettings()) === "plex") {
      const all: string[] = [];
      for (let offset = 0; ; offset += pageSize) {
        const page = selectLibraryFilePaths({ ...base, offset });
        all.push(...page);
        if (page.length < pageSize) break;
      }
      return all;
    }
    return selectLibraryFilePaths(base);
  }
  return selectLibraryFilePaths({
    mediaType: group.mediaType,
    subjectKind: group.subjectKind,
    subjectId: group.subjectId,
    limit: CONFIG.library.metadataFilesPerSubject.default,
  });
}

/** The write deps shared by the Library route, post-import passes and the job. */
export function libraryMetadataWriteDeps(): MetadataWriteDeps {
  return {
    groups: (mediaType) =>
      selectCatalogGroups(mediaType).filter((group) => group.fileCount > 0),
    metadata: selectSubjectMetadataByKey,
    aliases: (catalogKey) =>
      selectSubjectAliases(catalogKey).map((alias) => ({
        provider: alias.provider,
        providerId: alias.providerId,
      })),
    files: (group) => filesForGroup(group),
    root: (mediaType) => libraryRootFor(mediaType, effectiveSettings()),
  };
}

export function screenMetadataGetter(
  metadata: MetadataDeps,
): () => ScreenMetadataService | null {
  return () => {
    const tmdbProvider = metadata.providers?.get("tmdb");
    return tmdbProvider instanceof TmdbProvider
      ? createScreenMetadataService({ tmdb: tmdbProvider })
      : null;
  };
}

export function createLibraryMetadataComposition(
  options: LibraryMetadataCompositionOptions = {},
): LibraryMetadataComposition {
  const metadata = options.metadata ?? defaultMetadataDeps();
  const coverArt = options.coverArt === undefined ? new CoverArtArchive() : options.coverArt;
  const screen = screenMetadataGetter(metadata);
  const now = options.now ?? (() => new Date().toISOString());
  const writeDeps = libraryMetadataWriteDeps();
  const refreshDeps = (
    subjects: () => readonly MetadataRefreshSubject[],
  ): MetadataRefreshDeps => ({
    subjects,
    existing: selectSubjectMetadataByKey,
    write: writeSubjectMetadata,
    addAlias: writeSubjectAlias,
    addCandidates: insertMetadataCandidates,
    screen,
    coverArt,
    fanart: metadata.fanarttv ?? null,
    now,
    ...(options.local === undefined ? {} : { local: options.local }),
  });
  const refreshWith = (refreshOptions: MetadataRefreshOptions): Promise<MetadataRefreshReport> => {
    const groups = selectCatalogGroups(refreshOptions.mediaType);
    const subjects = refreshSubjectsFromGroups(
      groups,
      filesForGroup,
      refreshOptions.limit,
      {
        ...(refreshOptions.catalogKeys === undefined
          ? {}
          : { catalogKeys: refreshOptions.catalogKeys }),
        ...(refreshOptions.offset === undefined ? {} : { offset: refreshOptions.offset }),
      },
    );
    return refreshMetadata(refreshDeps(() => subjects), {
      ...refreshOptions,
      includeEpisodes:
        refreshOptions.includeEpisodes ??
        mediaMetadataLayout("tv", effectiveSettings()) === "plex",
    });
  };
  const writeWith = (writeOptions: MetadataWriteOptions): Promise<MetadataWriteReport> =>
    writeLibraryMetadata(writeDeps, writeOptions);
  return {
    metadata,
    coverArt,
    screen,
    refresh: refreshWith,
    refreshKeys: refreshWith,
    refreshSeries: async (catalogKeys, refreshOptions = {}) => {
      const subjects = refreshSeriesSubjects(catalogKeys);
      return refreshMetadata(
        refreshDeps(() => subjects),
        {
          dryRun: false,
          force: true,
          limit: Math.max(1, subjects.length),
          matchFloor: CONFIG.library.metadataMatchFloor.default,
          mediaType: "tv",
          catalogKeys: [...catalogKeys],
          includeEpisodes: false,
          ...(refreshOptions.signal === undefined ? {} : { signal: refreshOptions.signal }),
        },
      );
    },
    episodesForSeries: async (episodeOptions) => {
      const episodesBySeason = new Map<number, readonly ScreenEpisode[]>();
      const failedSeasons: number[] = [];
      const service = screen();
      if (service === null) {
        return { episodesBySeason, failedSeasons: [...episodeOptions.seasonNumbers] };
      }
      for (const seasonNumber of episodeOptions.seasonNumbers) {
        if (episodeOptions.signal?.aborted === true) break;
        try {
          const season = await service.season(episodeOptions.providerId, seasonNumber);
          episodesBySeason.set(seasonNumber, season.episodes ?? []);
        } catch {
          failedSeasons.push(seasonNumber);
        }
      }
      return { episodesBySeason, failedSeasons };
    },
    write: writeWith,
    writeKeys: writeWith,
    subjectTotal: (mediaType) => refreshSubjectTotal(selectCatalogGroups(mediaType)),
  };
}
