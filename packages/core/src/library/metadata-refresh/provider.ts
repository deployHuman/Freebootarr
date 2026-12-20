/**
 * Provider lookup for the refresh: online screen details, episode enrichment,
 * Fanart.tv art and the music cover fallback. Local evidence is passed in; this
 * module never writes.
 */

import { CONFIG } from "../../config/index.js";
import type { FanartTvArtwork } from "../../metadata/fanarttv.js";
import {
  screenDetailsFromTitle,
  type ScreenEpisode,
  type ScreenMetadataDetails,
  type ScreenMetadataService,
  type ScreenSearchCandidate,
  type ScreenSeason,
  type ScreenTitle,
} from "../../metadata/screen.js";
import { ProviderError } from "../../metadata/types.js";
import type { ArtworkRef } from "../catalog.js";
import {
  authFailure,
  musicReleaseIdOf,
  posterOf,
  resolveScreen,
  type LocalFacts,
  type MetadataRefreshSubject,
  type OnlineResult,
} from "../metadata-refresh-facts.js";
import type { MetadataRefreshDeps } from "./types.js";

export async function readOnline(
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

export async function lookupFanart(
  deps: MetadataRefreshDeps,
  local: LocalFacts,
  details: ScreenTitle | null,
  onlineAllowed: boolean,
): Promise<{
  readonly artwork: readonly FanartTvArtwork[];
  readonly warnings: readonly string[];
}> {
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
  return { artwork: fanartArt, warnings: fanartWarnings };
}

export async function lookupCoverArt(
  deps: MetadataRefreshDeps,
  subject: MetadataRefreshSubject,
  local: LocalFacts,
  onlineAllowed: boolean,
): Promise<ArtworkRef | null> {
  if (
    onlineAllowed &&
    posterOf(local) === null &&
    subject.mediaType === "music" &&
    deps.coverArt !== null &&
    deps.coverArt !== undefined
  ) {
    const releaseId = musicReleaseIdOf(subject);
    if (releaseId !== null && (await deps.coverArt.hasFront(releaseId))) {
      return {
        kind: "provider",
        provider: "cover-art-archive",
        id: releaseId,
        size: "250",
        source: "cover-art-archive",
      };
    }
  }
  return null;
}

export async function resolveScreenDetails(
  deps: MetadataRefreshDeps,
  subject: MetadataRefreshSubject,
  details: ScreenTitle | null,
  includeEpisodesForTv: boolean,
  wantedSeasons: ReadonlySet<number>,
  refetch: boolean,
): Promise<{
  readonly details: ScreenMetadataDetails | null;
  readonly warnings: readonly string[];
}> {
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
        refetch,
      );
      screenDetails = { ...screenDetails, seasons };
    }
  }
  return { details: screenDetails, warnings: episodeWarnings };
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
