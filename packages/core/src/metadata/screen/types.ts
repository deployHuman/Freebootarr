import type { TmdbProvider } from "../tmdb.js";

export type ScreenMediaKind = "movie" | "series";

export type ScreenArtworkKind = "poster" | "backdrop" | "logo" | "still";

export interface ScreenArtwork {
  readonly provider: "tmdb";
  readonly path: string;
  readonly kind: ScreenArtworkKind;
  readonly width: number | null;
  readonly height: number | null;
  readonly language: string | null;
}

export interface ScreenCastMember {
  readonly id: string | null;
  readonly name: string;
  readonly character: string | null;
  readonly order: number | null;
  readonly profilePath: string | null;
}

export interface ScreenTitleRating {
  readonly value: number;
  readonly votes: number;
}

export interface ScreenCollection {
  readonly id: string;
  readonly name: string;
  readonly overview: string | null;
}

/** The trimmed provider facts the metadata cache and NFO writer keep. */
export interface ScreenMetadataDetails {
  readonly originalTitle: string | null;
  readonly tagline: string | null;
  readonly releaseDate: string | null;
  readonly endDate: string | null;
  readonly status: string | null;
  readonly homepage: string | null;
  readonly certification: string | null;
  readonly runtimeMinutes: number | null;
  readonly rating: ScreenTitleRating | null;
  readonly genres: readonly string[];
  readonly countries: readonly string[];
  readonly studios: readonly string[];
  readonly keywords: readonly string[];
  readonly directors: readonly string[];
  readonly writers: readonly string[];
  readonly creators: readonly string[];
  readonly cast: readonly ScreenCastMember[];
  readonly collection: ScreenCollection | null;
  readonly seasons: readonly ScreenSeason[];
  readonly imdbId: string | null;
  readonly tvdbId: string | null;
}

export interface ScreenTitle {
  readonly provider: "tmdb";
  readonly id: string;
  readonly kind: ScreenMediaKind;
  readonly title: string;
  readonly originalTitle: string | null;
  readonly year: number | null;
  readonly releaseDate: string | null;
  readonly endDate: string | null;
  readonly overview: string | null;
  readonly tagline: string | null;
  readonly runtimeMinutes: number | null;
  readonly status: string | null;
  readonly homepage: string | null;
  readonly certification: string | null;
  readonly rating: ScreenTitleRating | null;
  readonly genres: readonly string[];
  readonly countries: readonly string[];
  readonly studios: readonly string[];
  readonly keywords: readonly string[];
  readonly directors: readonly string[];
  readonly writers: readonly string[];
  readonly creators: readonly string[];
  readonly cast: readonly ScreenCastMember[];
  readonly collection: ScreenCollection | null;
  readonly seasons: readonly ScreenSeason[];
  readonly externalIds: {
    readonly imdb: string | null;
    readonly tvdb: string | null;
  };
  readonly artwork: readonly ScreenArtwork[];
  readonly raw: unknown;
}

export interface ScreenSeason {
  readonly seriesId: string;
  readonly seasonNumber: number;
  readonly name: string | null;
  readonly overview: string | null;
  readonly airDate: string | null;
  readonly episodeCount: number | null;
  readonly poster: ScreenArtwork | null;
  /** Present when the season document (rather than a series summary) was read. */
  readonly episodes?: readonly ScreenEpisode[];
}

export interface ScreenEpisode {
  readonly seriesId: string;
  readonly seasonNumber: number;
  readonly episodeNumber: number;
  readonly id?: string | null;
  readonly title: string | null;
  readonly overview: string | null;
  readonly airDate: string | null;
  readonly runtimeMinutes: number | null;
  readonly still: ScreenArtwork | null;
}

export interface ScreenSearchCandidate {
  readonly provider: "tmdb";
  readonly id: string;
  readonly kind: ScreenMediaKind;
  readonly title: string;
  readonly originalTitle: string | null;
  readonly year: number | null;
  readonly overview: string | null;
  readonly poster: ScreenArtwork | null;
  readonly score: number | null;
}

export interface ScreenSearchQuery {
  readonly title: string;
  /** Omitted and null both mean "no year to compare"; the title alone decides. */
  readonly year?: number | null;
}

export interface ScreenMetadataServiceOptions {
  readonly tmdb: TmdbProvider;
}
