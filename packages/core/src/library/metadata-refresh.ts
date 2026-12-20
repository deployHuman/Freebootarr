/**
 * The metadata refresh: local evidence first, the provider only as a fallback.
 *
 * A refresh is a bounded, recorded walk over titles. For each title it reads
 * the NFO and sidecar art beside a representative file, then asks the screen
 * provider only when the local answer is incomplete. Local facts win; an online
 * answer fills a gap. A fuzzy or multiple match becomes a pending review
 * candidate instead of an accepted identity.
 *
 * This module writes the metadata cache, never an NFO, an image or a media
 * file. A dry run writes nothing; the report says what an apply would do.
 *
 * The fact and evidence helpers live in `metadata-refresh-facts.ts`; the review
 * queue re-search lives in `metadata-refresh-research.ts`. Both are re-exported
 * here where they were public.
 */

import { CONFIG } from "../config/index.js";
import type { MediaType } from "../domain.js";
import type { FanartTvArtwork, FanartTvClient } from "../metadata/fanarttv.js";
import {
  screenDetailsFromTitle,
  type ScreenEpisode,
  type ScreenMetadataService,
  type ScreenSearchCandidate,
  type ScreenSeason,
} from "../metadata/screen.js";
import { ProviderError } from "../metadata/types.js";
import { isMediaPath } from "../import/guard.js";
import { seasonNumbersFromFiles } from "./episode-files.js";
import {
  catalogKeyOf,
  type ArtworkRef,
  type CatalogGroup,
  type CatalogMetadataState,
  type MetadataCandidateInput,
  type SubjectMetadataRecord,
} from "./catalog.js";
import {
  albumDirsOf,
  artworkEntries,
  authFailure,
  candidatesFor,
  cleanName,
  emptyLocal,
  existingFacts,
  localArtRefs,
  localBackdrop,
  localFactsOfScreen,
  mergeLocal,
  musicReleaseIdOf,
  needsEpisodeEnrichment,
  onlineBackdrop,
  onlinePoster,
  posterOf,
  providerFromIds,
  providerFromSubjectId,
  resolveScreen,
  screenDirsOf,
  stateOf,
  type LocalFacts,
  type MetadataRefreshSubject,
  type OnlineResult,
} from "./metadata-refresh-facts.js";
import {
  readEpisodeLocalMetadata,
  readMovieLocalMetadata,
  readMusicLocalMetadata,
  readSeriesLocalMetadata,
  type LocalMetadataResult,
  type LocalMusicMetadata,
  type LocalScreenMetadata,
} from "./local-metadata.js";
import { readEmbeddedArtwork } from "./tags.js";

/** The event appended when a metadata refresh run completes. */
export const LIBRARY_METADATA_REFRESHED_EVENT = "library.metadata.refreshed";

export type { MetadataRefreshSubject };
export {
  researchMetadataCandidates,
  type MetadataResearchDeps,
  type MetadataResearchOptions,
  type MetadataResearchResult,
} from "./metadata-refresh-research.js";

export interface MetadataRefreshLocalReaders {
  movie(file: string): Promise<LocalMetadataResult<LocalScreenMetadata>>;
  episode(file: string): Promise<LocalMetadataResult<LocalScreenMetadata>>;
  series(directory: string): Promise<LocalMetadataResult<LocalScreenMetadata>>;
  music(directory: string): Promise<LocalMetadataResult<LocalMusicMetadata>>;
}

export interface MetadataRefreshDeps {
  subjects(limit: number): readonly MetadataRefreshSubject[];
  existing(catalogKey: string): SubjectMetadataRecord | null;
  write(record: SubjectMetadataRecord): void;
  /** Record every provider id the local or online answer proved. */
  addAlias?(input: {
    readonly catalogKey: string;
    readonly provider: string;
    readonly providerId: string;
    readonly kind: string;
  }): void;
  addCandidates(candidates: readonly MetadataCandidateInput[]): number;
  /**
   * The TMDb-backed reader, or a getter for it. The getter is what lets a key
   * pasted after startup take effect: the composition resolves the current
   * provider on every refresh, and `null` still means "no online screen source"
   * rather than an empty answer.
   */
  screen: ScreenMetadataService | null | (() => ScreenMetadataService | null);
  /** Music's online cover source; absent when the process has no adapter. */
  coverArt?: { hasFront(releaseId: string): Promise<boolean> } | null;
  /** Optional Fanart.tv artwork source for banners, clearart, disc art and logos. */
  fanart?: FanartTvClient | null | (() => FanartTvClient | null);
  now(): string;
  local?: MetadataRefreshLocalReaders;
}

export interface MetadataRefreshProgress {
  /** `start` is written before a title is read; `done` after its outcome is known. */
  readonly phase: "start" | "done";
  /** Subjects finished in this call, including the current one for `done`. */
  readonly processed: number;
  /** Subjects this call was given. */
  readonly total: number;
  readonly subject: {
    readonly catalogKey: string;
    readonly mediaType: MediaType;
    readonly name: string;
  };
  /** Present on `done`; skipped titles report `skipped` without a `start`. */
  readonly source?: MetadataRefreshSource | undefined;
  readonly state?: CatalogMetadataState | undefined;
  readonly warnings?: readonly string[] | undefined;
}

export interface MetadataRefreshOptions {
  readonly dryRun: boolean;
  readonly limit: number;
  /** Candidate score at or above which an online match may be accepted. */
  readonly matchFloor: number;
  /** Re-read a title that already has local/online metadata. */
  readonly force?: boolean;
  /** Limit the sweep to one media type. */
  readonly mediaType?: MediaType | undefined;
  /** Limit the sweep to these catalog keys, for a post-import refresh. */
  readonly catalogKeys?: readonly string[] | undefined;
  /** Skip this many matching subjects; a caller loops in bounded batches. */
  readonly offset?: number | undefined;
  /**
   * Allow the online fallbacks. Local sidecar and embedded art are still read
   * when this is false; a recovery import can fill covers without holding a
   * request open for every archive lookup.
   */
  readonly online?: boolean | undefined;
  /**
   * Stops the sweep between subjects.
   *
   * A sweep is serial by construction — the provider is paced at one request
   * every couple of seconds — so a five-hundred-title run is tens of minutes in
   * one request. Without a signal the only way to stop it is to stop the
   * process, and the run row can never say `cancelled` because nothing can
   * cancel it.
   */
  readonly signal?: AbortSignal | undefined;
  /** Called as each subject starts and finishes, for a progress stream. */
  readonly onProgress?: ((progress: MetadataRefreshProgress) => void) | undefined;
  /** Fetch season episode lists for a Plex TV layout; opt-in by the caller. */
  readonly includeEpisodes?: boolean | undefined;
}

export type MetadataRefreshSource =
  | "local"
  | "online"
  | "review"
  | "missing"
  | "skipped"
  | "error";

export interface MetadataRefreshItem {
  readonly catalogKey: string;
  readonly mediaType: MediaType;
  readonly name: string;
  readonly source: MetadataRefreshSource;
  readonly state: CatalogMetadataState;
  readonly warnings: readonly string[];
}

export interface MetadataRefreshReport {
  readonly dryRun: boolean;
  readonly scanned: number;
  readonly written: number;
  readonly local: number;
  readonly online: number;
  readonly review: number;
  readonly missing: number;
  readonly skipped: number;
  readonly errors: number;
  readonly items: readonly MetadataRefreshItem[];
}

async function readLocal(
  subject: MetadataRefreshSubject,
  readers: MetadataRefreshLocalReaders,
): Promise<LocalFacts> {
  // A subject's entries carry its side files too (screenshots, the release
  // NFO), newest first, so the reader must pick a media file to decide which
  // folder the title actually lives in.
  const file = subject.files.find(isMediaPath) ?? subject.files[0];
  if (file === undefined) return emptyLocal();

  if (subject.mediaType === "movie") {
    return localFactsOfScreen(await readers.movie(file));
  }

  if (subject.mediaType === "tv") {
    const episode = localFactsOfScreen(await readers.episode(file));
    let series: LocalFacts | null = null;
    for (const directory of screenDirsOf(file)) {
      const found = localFactsOfScreen(await readers.series(directory));
      if (
        found.title !== null ||
        found.providerIds.tmdb !== undefined ||
        found.providerIds.tvdb !== undefined ||
        found.providerIds.imdb !== undefined ||
        found.nfoPath !== null
      ) {
        series = found;
        break;
      }
    }
    return series === null ? episode : mergeLocal(series, episode);
  }

  let music: LocalFacts | null = null;
  for (const directory of albumDirsOf(file)) {
    const result = await readers.music(directory);
    const metadata = result.metadata;
    const found: LocalFacts = {
      title: metadata.album,
      year: metadata.year,
      overview: null,
      providerIds: {},
      artwork: metadata.artwork,
      embeddedPoster: null,
      nfoPath: null,
      warnings: result.warnings,
    };
    if (found.title !== null || found.artwork.length > 0) {
      music = found;
      break;
    }
  }
  const base = music ?? emptyLocal();
  if (posterOf(base) !== null) return base;
  const embedded = await readEmbeddedArtwork(file);
  return embedded === null
    ? base
    : {
        ...base,
        embeddedPoster: {
          kind: "embedded",
          path: file,
          mime: embedded.mime,
          source: "embedded",
        },
      };
}

async function readOnline(
  subject: MetadataRefreshSubject,
  title: string,
  year: number | null,
  provider: { provider: string; id: string } | null,
  deps: MetadataRefreshDeps,
  matchFloor: number,
): Promise<OnlineResult> {
  if (subject.mediaType === "music") {
    return { details: null, candidates: [], review: false, warnings: [] };
  }
  const screen = typeof deps.screen === "function" ? deps.screen() : deps.screen;
  if (screen === null) {
    return { details: null, candidates: [], review: false, warnings: [] };
  }
  try {
    if (provider !== null && provider.provider === "tmdb") {
      const details =
        subject.mediaType === "movie"
          ? await screen.movie(provider.id)
          : await screen.series(provider.id);
      return { details, candidates: [], review: false, warnings: [] };
    }
    if (provider !== null && (provider.provider === "tvdb" || provider.provider === "imdb")) {
      const found = await screen.findByExternalId(provider.provider, provider.id);
      if (found === null) return { details: null, candidates: [], review: false, warnings: [] };
      // `/find` answers a lightweight summary; the rich details (cast, images,
      // certification) come from the full entity by the id it resolved.
      const details =
        found.kind === "movie" ? await screen.movie(found.id) : await screen.series(found.id);
      return { details, candidates: [], review: false, warnings: [] };
    }
    const kind = subject.mediaType === "movie" ? "movie" : "series";
    const candidates = await screen.search(kind, title, year);
    const credible = candidates.filter((candidate) => (candidate.score ?? 0) >= matchFloor);
    if (credible.length === 1) {
      const candidate = credible[0] as ScreenSearchCandidate;
      const details =
        candidate.kind === "movie"
          ? await screen.movie(candidate.id)
          : await screen.series(candidate.id);
      return { details, candidates: credible, review: false, warnings: [] };
    }
    if (credible.length > 1) {
      return { details: null, candidates: credible, review: true, warnings: [] };
    }
    // A search that answered but nothing cleared the floor is still a question
    // a person can answer. Keep the first few provider hits in the review queue
    // rather than calling the title missing and losing the only evidence.
    if (candidates.length > 0) {
      return {
        details: null,
        candidates: candidates.slice(0, CONFIG.library.metadataReviewCandidates.default),
        review: true,
        warnings: [],
      };
    }
    return { details: null, candidates: [], review: false, warnings: [] };
  } catch (error) {
    if (ProviderError.is(error) && error.kind === "auth") {
      throw authFailure("TMDB", error);
    }
    return {
      details: null,
      candidates: [],
      review: false,
      warnings: [
        `online lookup failed: ${error instanceof Error ? error.message : String(error)}`,
      ],
    };
  }
}

async function enrichSeasonsWithEpisodes(
  screen: ScreenMetadataService,
  seriesId: string,
  seasons: readonly ScreenSeason[],
  wanted: ReadonlySet<number>,
  warnings: string[],
  refetch: boolean,
): Promise<readonly ScreenSeason[]> {
  const enriched = [...seasons];
  for (let index = 0; index < enriched.length; index += 1) {
    const season = enriched[index] as ScreenSeason;
    if (wanted.size > 0 && !wanted.has(season.seasonNumber)) continue;
    if (season.episodeCount === 0) continue;
    if (season.episodes !== undefined && !refetch) continue;
    try {
      const detailed = await screen.season(seriesId, season.seasonNumber);
      const episodes: readonly ScreenEpisode[] = detailed.episodes ?? [];
      enriched[index] = {
        ...season,
        ...detailed,
        poster: detailed.poster ?? season.poster,
        episodeCount: detailed.episodeCount ?? season.episodeCount,
        seriesId: season.seriesId,
        seasonNumber: season.seasonNumber,
        episodes,
      };
    } catch (error) {
      if (ProviderError.is(error) && error.kind === "auth") {
        throw authFailure("TMDB", error);
      }
      warnings.push(
        `episode lookup failed for season ${season.seasonNumber}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }
  return enriched;
}

export async function refreshMetadata(
  deps: MetadataRefreshDeps,
  options: MetadataRefreshOptions,
): Promise<MetadataRefreshReport> {
  const readers: MetadataRefreshLocalReaders = deps.local ?? {
    movie: readMovieLocalMetadata,
    episode: readEpisodeLocalMetadata,
    series: readSeriesLocalMetadata,
    music: readMusicLocalMetadata,
  };
  const subjects = deps.subjects(options.limit);
  const total = subjects.length;
  const items: MetadataRefreshItem[] = [];
  let written = 0;
  let localCount = 0;
  let onlineCount = 0;
  let reviewCount = 0;
  let missingCount = 0;
  let skipped = 0;
  let errors = 0;
  const includeEpisodesForTv = options.includeEpisodes === true;

  for (const subject of subjects) {
    if (options.signal?.aborted === true) {
      // A partial answer, not a failure: what is written is written, and the
      // caller decides what to record. The counts below describe the work done.
      break;
    }
    const existing = deps.existing(subject.catalogKey);
    // A screen record from before rich details existed still needs one refresh
    // even when its basic local fields were complete.
    const screenWithoutDetails =
      subject.mediaType !== "music" && (existing?.details ?? null) === null;
    const wantedSeasons =
      includeEpisodesForTv && subject.mediaType === "tv"
        ? seasonNumbersFromFiles(subject.files)
        : new Set<number>();
    const episodesMissing =
      includeEpisodesForTv &&
      subject.mediaType === "tv" &&
      (existing?.details ?? null) !== null &&
      needsEpisodeEnrichment(existing?.details?.seasons ?? [], wantedSeasons);
    if (
      !options.force &&
      existing !== null &&
      (existing.state === "local" || existing.state === "online") &&
      !screenWithoutDetails &&
      !episodesMissing
    ) {
      skipped += 1;
      const skippedName = existing.name || subject.name;
      items.push({
        catalogKey: subject.catalogKey,
        mediaType: subject.mediaType,
        name: skippedName,
        source: "skipped",
        state: existing.state,
        warnings: [],
      });
      options.onProgress?.({
        phase: "done",
        processed: items.length,
        total,
        subject: {
          catalogKey: subject.catalogKey,
          mediaType: subject.mediaType,
          name: skippedName,
        },
        source: "skipped",
        state: existing.state,
        warnings: [],
      });
      continue;
    }

    options.onProgress?.({
      phase: "start",
      processed: items.length,
      total,
      subject: {
        catalogKey: subject.catalogKey,
        mediaType: subject.mediaType,
        name: subject.name,
      },
    });
    try {
      const onlineAllowed = options.online !== false;
      const at = deps.now();
      const local = await readLocal(subject, readers);
      const previous = existingFacts(existing);
      const fallback = cleanName(subject.name);
      const localProvider =
        providerFromIds(local.providerIds) ?? providerFromSubjectId(subject.subjectId);
      const title =
        local.title ??
        previous.name ??
        fallback.title ??
        subject.name;
      const year = local.year ?? previous.year ?? fallback.year;
      const online = onlineAllowed
        ? await readOnline(subject, title, year, localProvider, deps, options.matchFloor)
        : { details: null, candidates: [], review: false, warnings: [] };
      const details = online.details;
      const fanartClient = typeof deps.fanart === "function" ? deps.fanart() : deps.fanart;
      let fanartArt: readonly FanartTvArtwork[] = [];
      const fanartWarnings: string[] = [];
      if (onlineAllowed && details !== null && fanartClient !== null && fanartClient !== undefined) {
        const fanartId =
          details.kind === "movie"
            ? details.id
            : (details.externalIds.tvdb ?? local.providerIds.tvdb ?? null);
        if (fanartId !== null) {
          try {
            fanartArt =
              details.kind === "movie"
                ? await fanartClient.movie(fanartId)
                : await fanartClient.series(fanartId);
          } catch (error) {
            if (ProviderError.is(error) && error.kind === "auth") {
              throw authFailure("Fanart.tv", error);
            }
            if (!(ProviderError.is(error) && error.kind === "missing")) {
              fanartWarnings.push(
                `fanart.tv lookup failed: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          }
        }
      }
      const remoteProvider =
        details === null
          ? null
          : { provider: "tmdb", id: details.id };
      const chosenProvider = localProvider ?? remoteProvider;
      const provider =
        chosenProvider?.provider ?? previous.provider ?? null;
      const providerId =
        chosenProvider?.id ?? previous.providerId ?? null;
      const name =
        local.title ??
        details?.title ??
        previous.name ??
        fallback.title ??
        subject.name;
      const chosenYear =
        local.year ?? details?.year ?? previous.year ?? fallback.year;
      const overview =
        local.overview ?? details?.overview ?? previous.overview;
      let coverArt: ArtworkRef | null = null;
      if (
        onlineAllowed &&
        posterOf(local) === null &&
        subject.mediaType === "music" &&
        deps.coverArt !== null &&
        deps.coverArt !== undefined
      ) {
        const releaseId = musicReleaseIdOf(subject);
        if (releaseId !== null && (await deps.coverArt.hasFront(releaseId))) {
          coverArt = {
            kind: "provider",
            provider: "cover-art-archive",
            id: releaseId,
            size: "250",
            source: "cover-art-archive",
          };
        }
      }
      const poster =
        posterOf(local) ??
        coverArt ??
        onlinePoster(details) ??
        previous.poster;
      const backdrop =
        localBackdrop(local.artwork) ??
        onlineBackdrop(details) ??
        previous.backdrop;
      const state = stateOf({
        local,
        online: details,
        coverArt,
        review: online.review,
      });
      let screenDetails = details === null ? null : screenDetailsFromTitle(details);
      const episodeWarnings: string[] = [];
      if (
        details !== null &&
        subject.mediaType === "tv" &&
        includeEpisodesForTv &&
        screenDetails !== null
      ) {
        const screen = resolveScreen(deps);
        if (screen !== null) {
          const seasons = await enrichSeasonsWithEpisodes(
            screen,
            details.id,
            screenDetails.seasons,
            wantedSeasons,
            episodeWarnings,
            options.force === true,
          );
          screenDetails = { ...screenDetails, seasons };
        }
      }
      const record: SubjectMetadataRecord = {
        catalogKey: subject.catalogKey,
        mediaType: subject.mediaType,
        subjectKind: subject.subjectKind,
        subjectId: subject.subjectId,
        name,
        sortName: existing?.sortName ?? null,
        year: chosenYear,
        overview,
        provider,
        providerId,
        poster,
        backdrop,
        details: screenDetails ?? existing?.details ?? null,
        artwork:
          details === null
            ? (existing?.artwork ?? [])
            : artworkEntries(details, fanartArt),
        localNfoPath: local.nfoPath ?? existing?.localNfoPath ?? null,
        localArt:
          local.artwork.length > 0 || local.embeddedPoster !== null
            ? [
                ...localArtRefs(local.artwork),
                ...(local.embeddedPoster === null ? [] : [local.embeddedPoster]),
              ]
            : existing?.localArt ?? [],
        provenance: {
          ...(existing?.provenance ?? {}),
          ...(local.title === null ? {} : { name: "local-nfo" }),
          ...(local.year === null ? {} : { year: "local-nfo" }),
          ...(local.overview === null ? {} : { overview: "local-nfo" }),
          ...(details === null ? {} : { name: local.title === null ? "tmdb" : "local-nfo" }),
          ...(local.embeddedPoster === null ? {} : { art: "embedded" }),
          ...(coverArt === null ? {} : { art: "cover-art-archive" }),
        },
        state,
        fetchedAt: details === null && coverArt === null ? existing?.fetchedAt ?? null : at,
        updatedAt: at,
      };

      if (!options.dryRun) {
        deps.write(record);
        written += 1;
        for (const [providerName, providerValue] of [
          ["tmdb", local.providerIds.tmdb],
          ["tvdb", local.providerIds.tvdb],
          ["imdb", local.providerIds.imdb],
        ] as const) {
          if (providerValue !== undefined) {
            deps.addAlias?.({
              catalogKey: subject.catalogKey,
              provider: providerName,
              providerId: providerValue,
              kind: subject.subjectKind,
            });
          }
        }
        if (chosenProvider !== null) {
          deps.addAlias?.({
            catalogKey: subject.catalogKey,
            provider: chosenProvider.provider,
            providerId: chosenProvider.id,
            kind: subject.subjectKind,
          });
        }
        if (details !== null) {
          for (const [providerName, providerValue] of [
            ["tmdb", details.id],
            ["imdb", screenDetails?.imdbId ?? null],
            ["tvdb", screenDetails?.tvdbId ?? null],
          ] as const) {
            if (providerValue === null) continue;
            deps.addAlias?.({
              catalogKey: subject.catalogKey,
              provider: providerName,
              providerId: providerValue,
              kind: subject.subjectKind,
            });
          }
        }
        if (online.review) {
          deps.addCandidates(
            candidatesFor({
              subject,
              candidates: online.candidates,
              local,
              title,
              year,
              at,
            }),
          );
        }
      }

      const source: MetadataRefreshSource =
        online.review
          ? "review"
          : state === "local" || state === "partial"
            ? "local"
            : state === "online"
              ? "online"
              : "missing";
      if (source === "local") localCount += 1;
      else if (source === "online") onlineCount += 1;
      else if (source === "review") reviewCount += 1;
      else missingCount += 1;

      const warnings = [...local.warnings, ...online.warnings, ...fanartWarnings, ...episodeWarnings];
      items.push({
        catalogKey: subject.catalogKey,
        mediaType: subject.mediaType,
        name,
        source,
        state,
        warnings,
      });
      options.onProgress?.({
        phase: "done",
        processed: items.length,
        total,
        subject: {
          catalogKey: subject.catalogKey,
          mediaType: subject.mediaType,
          name,
        },
        source,
        state,
        warnings,
      });
    } catch (error) {
      if (ProviderError.is(error) && error.kind === "auth") throw error;
      errors += 1;
      const warnings = [error instanceof Error ? error.message : String(error)];
      items.push({
        catalogKey: subject.catalogKey,
        mediaType: subject.mediaType,
        name: subject.name,
        source: "error",
        state: "missing",
        warnings,
      });
      options.onProgress?.({
        phase: "done",
        processed: items.length,
        total,
        subject: {
          catalogKey: subject.catalogKey,
          mediaType: subject.mediaType,
          name: subject.name,
        },
        source: "error",
        state: "missing",
        warnings,
      });
    }
  }

  return {
    dryRun: options.dryRun,
    // What was visited, which is `items.length` even when an abort cut the walk
    // short. `subjects.length` would report the whole batch as read, and the
    // caller pages by this number.
    scanned: items.length,
    written,
    local: localCount,
    online: onlineCount,
    review: reviewCount,
    missing: missingCount,
    skipped,
    errors,
    items,
  };
}

/** A group's canonical refresh subject; exported so a caller builds the same key. */
export function refreshSubjectOf(
  group: CatalogGroup,
  files: readonly string[],
): MetadataRefreshSubject {
  const catalogKey = catalogKeyOf(group.mediaType, group.subjectKind, group.subjectId);
  const tv = group.mediaType === "tv";
  const subjectId = tv ? catalogKey.slice("tv:series:".length) : group.subjectId;
  return {
    catalogKey,
    mediaType: group.mediaType,
    subjectKind: tv ? "series" : group.subjectKind,
    subjectId,
    name: group.subjectName,
    files,
    lastAddedAt: group.lastAddedAt,
  };
}

/**
 * Build one subject per title. A TV show is several episode groups in the
 * placement ledger; the first one provides the name and the rest are skipped.
 */
export function refreshSubjectsFromGroups(
  groups: readonly CatalogGroup[],
  filesFor: (group: CatalogGroup) => readonly string[],
  limit: number,
  options: {
    readonly catalogKeys?: readonly string[] | undefined;
    readonly offset?: number | undefined;
  } = {},
): MetadataRefreshSubject[] {
  const wanted =
    options.catalogKeys === undefined ? null : new Set(options.catalogKeys);
  const offset = Math.max(0, Math.trunc(options.offset ?? 0));
  const subjects: MetadataRefreshSubject[] = [];
  const seen = new Set<string>();
  let matched = 0;
  for (const group of groups) {
    const key = catalogKeyOf(group.mediaType, group.subjectKind, group.subjectId);
    if (seen.has(key)) continue;
    if (wanted !== null && !wanted.has(key)) continue;
    seen.add(key);
    if (matched < offset) {
      matched += 1;
      continue;
    }
    const files = filesFor(group);
    if (files.length === 0) continue;
    matched += 1;
    subjects.push(refreshSubjectOf(group, files));
    if (subjects.length >= limit) break;
  }
  return subjects;
}
