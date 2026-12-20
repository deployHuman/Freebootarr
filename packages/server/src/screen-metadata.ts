/**
 * Title metadata after an import: TMDB facts for a film or show, then the NFO
 * and artwork files Jellyfin and Kodi read; local album art and tags for
 * music, so its catalog tile has a poster before the scheduled sweep.
 *
 * The same job composition the Library tools use, narrowed to one catalog key
 * so an import does not depend on a person remembering a second button. A
 * failure here is a warning on the import tick, never a failed import: the
 * media is already placed and recorded.
 */

import {
  CONFIG,
  CoverArtArchive,
  TmdbProvider,
  catalogIdentityOf,
  createScreenMetadataService,
  effectiveSettings,
  insertMetadataCandidates,
  libraryRootFor,
  loggerFor,
  mediaMetadataLayout,
  readEpisodeLocalMetadata,
  readMovieLocalMetadata,
  readMusicLocalMetadata,
  readSeriesLocalMetadata,
  refreshMetadata,
  refreshSubjectsFromGroups,
  selectCatalogGroups,
  selectSubjectMetadataByKey,
  writeLibraryMetadata,
  writeSubjectAlias,
  writeSubjectMetadata,
  type LocalMetadataOptions,
  type MetadataRefreshLocalReaders,
  type MetadataRefreshReport,
  type MetadataRefreshSubject,
  type MetadataWriteReport,
  type MediaType,
} from "@freebootarr/core";

import { metadataProviderSource } from "./metadata-deps.js";
import {
  filesForGroup,
  libraryMetadataWriteDeps,
  type LibraryMetadataComposition,
} from "./library-metadata.js";

export interface ScreenEnrichSummary {
  readonly catalogKey: string;
  readonly refreshed: MetadataRefreshReport;
  readonly written: MetadataWriteReport | null;
}

export interface ScreenEnrichOptions {
  readonly actor?: string;
  readonly now?: () => string;
  /** Use the app's composition (injected providers) rather than the process default. */
  readonly composition?: {
    refresh: LibraryMetadataComposition["refresh"];
    write: LibraryMetadataComposition["write"];
  };
}

/**
 * Refresh one screen catalog key from TMDB and, when file writes are enabled,
 * write its NFO and artwork. Returns null when no TMDB provider is configured
 * or the key does not name a screen title with placed files.
 */
export async function enrichScreenSubject(
  catalogKey: string,
  options: ScreenEnrichOptions = {},
): Promise<ScreenEnrichSummary | null> {
  let identity: ReturnType<typeof catalogIdentityOf>;
  try {
    identity = catalogIdentityOf(catalogKey);
  } catch {
    return null;
  }
  if (identity.mediaType === "music") return null;
  const mediaType: MediaType = identity.mediaType;
  if (options.composition !== undefined) {
    const refreshed = await options.composition.refresh({
      dryRun: false,
      force: true,
      limit: 1,
      matchFloor: CONFIG.library.metadataMatchFloor.default,
      mediaType,
      catalogKeys: [catalogKey],
    });
    if (refreshed.scanned === 0) return null;
    const written =
      effectiveSettings().library.write_metadata === true
        ? await options.composition.write({
            dryRun: false,
            confirm: true,
            catalogKeys: [catalogKey],
            limit: 1,
            includeArtwork: true,
            actor: options.actor ?? "job:import-poll",
          })
        : null;
    return { catalogKey, refreshed, written };
  }
  const source = metadataProviderSource();
  const tmdb = source.providers.get("tmdb");
  if (!(tmdb instanceof TmdbProvider)) return null;
  const screen = createScreenMetadataService({ tmdb });
  const groups = selectCatalogGroups(mediaType, catalogKey).filter(
    (group) => group.fileCount > 0,
  );
  if (groups.length === 0) return null;
  const subjects: MetadataRefreshSubject[] = refreshSubjectsFromGroups(
    groups,
    filesForGroup,
    1,
    { catalogKeys: [catalogKey] },
  );
  if (subjects.length === 0) return null;
  const now = options.now ?? (() => new Date().toISOString());
  const refreshed = await refreshMetadata(
    {
      subjects: () => subjects,
      existing: selectSubjectMetadataByKey,
      write: writeSubjectMetadata,
      addAlias: writeSubjectAlias,
      addCandidates: insertMetadataCandidates,
      screen,
      coverArt: null,
      fanart: source.fanarttv,
      now,
    },
    {
      dryRun: false,
      force: true,
      limit: 1,
      matchFloor: CONFIG.library.metadataMatchFloor.default,
      mediaType,
      catalogKeys: [catalogKey],
      includeEpisodes: mediaMetadataLayout("tv", effectiveSettings()) === "plex",
    },
  );
  const written = await writeScreenSubject(catalogKey, options);
  return { catalogKey, refreshed, written };
}

export interface MusicRefreshOptions {
  readonly now?: () => string;
  readonly composition?: Pick<LibraryMetadataComposition, "refresh">;
}

/**
 * Refresh one music catalog key from its files: the album sidecar cover or the
 * first track's embedded art becomes the catalog poster, and the tags supply
 * the title and year. A MusicBrainz subject with no local cover falls back to
 * the Cover Art Archive. Returns null when the key is not a placed music title.
 */
export async function refreshMusicSubject(
  catalogKey: string,
  options: MusicRefreshOptions = {},
): Promise<MetadataRefreshReport | null> {
  let identity: ReturnType<typeof catalogIdentityOf>;
  try {
    identity = catalogIdentityOf(catalogKey);
  } catch {
    return null;
  }
  if (identity.mediaType !== "music") return null;
  if (options.composition !== undefined) {
    const refreshed = await options.composition.refresh({
      dryRun: false,
      force: true,
      limit: 1,
      matchFloor: CONFIG.library.metadataMatchFloor.default,
      mediaType: "music",
      catalogKeys: [catalogKey],
    });
    return refreshed.scanned === 0 ? null : refreshed;
  }
  const groups = selectCatalogGroups("music", catalogKey).filter(
    (group) => group.fileCount > 0,
  );
  if (groups.length === 0) return null;
  const subjects = refreshSubjectsFromGroups(groups, filesForGroup, 1, {
    catalogKeys: [catalogKey],
  });
  if (subjects.length === 0) return null;
  // The local readers already bound how much they read; the configured root
  // is what also bounds *where* they may follow a path before a sidecar path
  // is recorded for the artwork route to serve.
  const root = libraryRootFor("music", effectiveSettings()).trim();
  const rootOptions: LocalMetadataOptions | undefined = root === "" ? undefined : { root };
  const local: MetadataRefreshLocalReaders = {
    movie: (file) => readMovieLocalMetadata(file, rootOptions),
    episode: (file) => readEpisodeLocalMetadata(file, rootOptions),
    series: (directory) => readSeriesLocalMetadata(directory, rootOptions),
    music: (directory) => readMusicLocalMetadata(directory, rootOptions),
  };
  const refreshed = await refreshMetadata(
    {
      subjects: () => subjects,
      existing: selectSubjectMetadataByKey,
      write: writeSubjectMetadata,
      addAlias: writeSubjectAlias,
      addCandidates: insertMetadataCandidates,
      screen: null,
      coverArt: new CoverArtArchive(),
      fanart: null,
      local,
      now: options.now ?? (() => new Date().toISOString()),
    },
    {
      dryRun: false,
      force: true,
      limit: 1,
      matchFloor: CONFIG.library.metadataMatchFloor.default,
      mediaType: "music",
      catalogKeys: [catalogKey],
    },
  );
  return refreshed.scanned === 0 ? null : refreshed;
}

/** Write NFO and artwork for one screen title already refreshed in the cache. */
export async function writeScreenSubject(
  catalogKey: string,
  options: ScreenEnrichOptions = {},
): Promise<MetadataWriteReport | null> {
  let identity: ReturnType<typeof catalogIdentityOf>;
  try {
    identity = catalogIdentityOf(catalogKey);
  } catch {
    return null;
  }
  if (identity.mediaType === "music") return null;
  if (effectiveSettings().library.write_metadata !== true) return null;
  const groups = selectCatalogGroups(identity.mediaType, catalogKey).filter(
    (group) => group.fileCount > 0,
  );
  if (groups.length === 0) return null;
  return writeLibraryMetadata(
    libraryMetadataWriteDeps(),
    {
      dryRun: false,
      confirm: true,
      catalogKeys: [catalogKey],
      limit: 1,
      includeArtwork: true,
      actor: options.actor ?? "job:import-poll",
    },
  );
}

/** Targeted writes after a scan or adopt found new screen titles. */
export async function writeScreenSubjects(
  catalogKeys: readonly string[],
  options: ScreenEnrichOptions = {},
): Promise<void> {
  for (const catalogKey of new Set(catalogKeys)) {
    if (catalogKey.startsWith("music:")) continue;
    try {
      await writeScreenSubject(catalogKey, options);
    } catch (error) {
      // One title with a bad root must not stop the rest of the new imports.
      loggerFor("library").warn("screen metadata write failed", {
        catalogKey,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
