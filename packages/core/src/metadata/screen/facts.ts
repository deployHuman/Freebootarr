/**
 * The screen facts both Library and Discover title pages show.
 *
 * Cached subject metadata and a live TMDB detail document carry the same
 * trimmed screen facts; mapping them once keeps the two title surfaces from
 * drifting field by field.
 */

import type {
  ScreenCastMember,
  ScreenCollection,
  ScreenMetadataDetails,
  ScreenSeason,
} from "./types.js";

export interface ScreenCastFact {
  readonly id: string | null;
  readonly name: string;
  readonly character: string | null;
  readonly order: number | null;
  readonly profilePath: string | null;
}

export interface ScreenSeasonFact {
  readonly seasonNumber: number;
  readonly name: string | null;
  readonly overview: string | null;
  readonly airDate: string | null;
  readonly episodeCount: number | null;
  readonly posterPath: string | null;
}

export interface ScreenTitleFacts {
  readonly imdbId: string | null;
  readonly tmdbId: string | null;
  readonly tvdbId: string | null;
  readonly cast: ScreenCastFact[];
  readonly seasons: ScreenSeasonFact[];
  readonly collection: ScreenCollection | null;
  readonly tagline: string | null;
  readonly certification: string | null;
  readonly releaseDate: string | null;
  readonly endDate: string | null;
  readonly status: string | null;
  readonly homepage: string | null;
  readonly countries: string[];
  readonly studios: string[];
  readonly directors: string[];
  readonly writers: string[];
  readonly creators: string[];
  readonly keywords: string[];
  readonly genres: string[];
  readonly runtimeMinutes: number | null;
}

function castFact(member: ScreenCastMember): ScreenCastFact {
  return {
    id: member.id,
    name: member.name,
    character: member.character,
    order: member.order,
    profilePath: member.profilePath,
  };
}

function seasonFact(season: ScreenSeason): ScreenSeasonFact {
  return {
    seasonNumber: season.seasonNumber,
    name: season.name,
    overview: season.overview,
    airDate: season.airDate,
    episodeCount: season.episodeCount,
    posterPath: season.poster?.path ?? null,
  };
}

export function screenTitleFacts(
  details: ScreenMetadataDetails | null,
  tmdbId: string | null,
): ScreenTitleFacts {
  if (details === null) {
    return {
      imdbId: null,
      tmdbId,
      tvdbId: null,
      cast: [],
      seasons: [],
      collection: null,
      tagline: null,
      certification: null,
      releaseDate: null,
      endDate: null,
      status: null,
      homepage: null,
      countries: [],
      studios: [],
      directors: [],
      writers: [],
      creators: [],
      keywords: [],
      genres: [],
      runtimeMinutes: null,
    };
  }
  return {
    imdbId: details.imdbId,
    tmdbId,
    tvdbId: details.tvdbId,
    cast: details.cast.map(castFact),
    seasons: details.seasons.map(seasonFact),
    collection: details.collection,
    tagline: details.tagline,
    certification: details.certification,
    releaseDate: details.releaseDate,
    endDate: details.endDate,
    status: details.status,
    homepage: details.homepage,
    countries: [...details.countries],
    studios: [...details.studios],
    directors: [...details.directors],
    writers: [...details.writers],
    creators: [...details.creators],
    keywords: [...details.keywords],
    genres: [...details.genres],
    runtimeMinutes: details.runtimeMinutes,
  };
}
