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
  catalogIdentityOf,
  effectiveSettings,
  libraryRootFor,
  loggerFor,
  readEpisodeLocalMetadata,
  readMovieLocalMetadata,
  readMusicLocalMetadata,
  readSeriesLocalMetadata,
  selectCatalogGroups,
  type LocalMetadataOptions,
  type MetadataRefreshLocalReaders,
  type MetadataRefreshReport,
  type MetadataWriteReport,
  type MediaType,
} from "@freebootarr/core";

import {
  createLibraryMetadataComposition,
  type LibraryMetadataComposition,
} from "./library-metadata.js";

type RefreshComposition = Pick<LibraryMetadataComposition, "refresh"> & {
  readonly refreshKeys?: LibraryMetadataComposition["refreshKeys"];
};

type WriteComposition = Pick<LibraryMetadataComposition, "write"> & {
  readonly writeKeys?: LibraryMetadataComposition["writeKeys"];
};

function refreshKeys(
  composition: RefreshComposition,
  options: Parameters<LibraryMetadataComposition["refreshKeys"]>[0],
): Promise<MetadataRefreshReport> {
  return composition.refreshKeys === undefined
    ? composition.refresh(options)
    : composition.refreshKeys(options);
}

function writeKeys(
  composition: WriteComposition,
  options: Parameters<LibraryMetadataComposition["writeKeys"]>[0],
): Promise<MetadataWriteReport> {
  return composition.writeKeys === undefined
    ? composition.write(options)
    : composition.writeKeys(options);
}

export interface ScreenEnrichSummary {
  readonly catalogKey: string;
  readonly refreshed: MetadataRefreshReport;
  readonly written: MetadataWriteReport | null;
}

export interface ScreenEnrichOptions {
  readonly actor?: string;
  readonly now?: () => string;
  /** Use the app's composition (injected providers) rather than the process default. */
  readonly composition?: RefreshComposition & WriteComposition;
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
  let composition: RefreshComposition & WriteComposition;
  if (options.composition === undefined) {
    const created = createLibraryMetadataComposition(
      options.now === undefined ? {} : { now: options.now },
    );
    // The process-default path answers null when no TMDB provider is
    // configured; an injected composition keeps its own provider state.
    if (created.screen() === null) return null;
    const groups = selectCatalogGroups(mediaType, catalogKey).filter(
      (group) => group.fileCount > 0,
    );
    if (groups.length === 0) return null;
    composition = created;
  } else {
    composition = options.composition;
  }
  const refreshed = await refreshKeys(composition, {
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
      ? await writeKeys(composition, {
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

export interface MusicRefreshOptions {
  readonly now?: () => string;
  readonly composition?: RefreshComposition;
}

function musicLocalReaders(): MetadataRefreshLocalReaders {
  // The local readers already bound how much they read; the configured root
  // is what also bounds *where* they may follow a path before a sidecar path
  // is recorded for the artwork route to serve.
  const root = libraryRootFor("music", effectiveSettings()).trim();
  const rootOptions: LocalMetadataOptions | undefined = root === "" ? undefined : { root };
  return {
    movie: (file) => readMovieLocalMetadata(file, rootOptions),
    episode: (file) => readEpisodeLocalMetadata(file, rootOptions),
    series: (directory) => readSeriesLocalMetadata(directory, rootOptions),
    music: (directory) => readMusicLocalMetadata(directory, rootOptions),
  };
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
  let composition: RefreshComposition;
  if (options.composition === undefined) {
    const groups = selectCatalogGroups("music", catalogKey).filter(
      (group) => group.fileCount > 0,
    );
    if (groups.length === 0) return null;
    composition = createLibraryMetadataComposition({
      // Music has no screen provider or Fanart.tv lookup; the local readers and
      // Cover Art Archive are the whole refresh.
      metadata: { fanarttv: null },
      ...(options.now === undefined ? {} : { now: options.now }),
      local: musicLocalReaders(),
    });
  } else {
    composition = options.composition;
  }
  const refreshed = await refreshKeys(composition, {
    dryRun: false,
    force: true,
    limit: 1,
    matchFloor: CONFIG.library.metadataMatchFloor.default,
    mediaType: "music",
    catalogKeys: [catalogKey],
  });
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
  const composition = options.composition ?? createLibraryMetadataComposition();
  return writeKeys(composition, {
    dryRun: false,
    confirm: true,
    catalogKeys: [catalogKey],
    limit: 1,
    includeArtwork: true,
    actor: options.actor ?? "job:import-poll",
  });
}

/** Targeted writes after a scan or adopt found new screen titles. */
export async function writeScreenSubjects(
  catalogKeys: readonly string[],
  options: ScreenEnrichOptions = {},
): Promise<void> {
  for (const catalogKey of new Set(catalogKeys)) {
    let identity: ReturnType<typeof catalogIdentityOf>;
    try {
      identity = catalogIdentityOf(catalogKey);
    } catch {
      continue;
    }
    if (identity.mediaType === "music") continue;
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
