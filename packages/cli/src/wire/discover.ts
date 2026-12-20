/** Screen discovery (Discover → New). Mirrors `packages/server/src/discover.ts`. */

export interface DiscoverGenreView {
  id: number;
  name: string;
}

export interface DiscoverTitleDetails {
  catalogKey: string;
  title: string;
  year: number | null;
  overview: string | null;
  genres: string[];
  runtimeMinutes: number | null;
  cast: { name: string; character: string | null }[];
  imdbId: string | null;
  ratings: { source: "TMDB" | "IMDb" | "Rotten Tomatoes" | "Metacritic"; value: number; scale: 10 | 100 }[];
  ratingsWarning: string | null;
}

export interface DiscoverCardView {
  id: string;
  mediaType: "movie" | "tv";
  subjectKind: "movie" | "series";
  provider: "tmdb";
  providerId: string;
  subjectId: string;
  catalogKey: string;
  title: string;
  originalTitle: string | null;
  year: number | null;
  date: string;
  overview: string | null;
  posterPath: string | null;
  backdropPath: string | null;
  genreIds: number[];
  genres: string[];
  popularity: number | null;
  voteAverage: number | null;
  voteCount: number | null;
  originalLanguage: string | null;
  state: "new" | "owned" | "wanted" | "dismissed";
  /** Present when state is "wanted": the latest search/grab state behind the badge. */
  wantedStatus?: DiscoverCardWantedStatus;
}

export interface DiscoverCardWantedStatus {
  phase:
    | "not-searched"
    | "no-results"
    | "no-qualifying"
    | "search-error"
    | "grab-sent"
    | "queued"
    | "downloading"
    | "stalled"
    | "download-paused"
    | "download-failed"
    | "outside-match"
    | "import-pending"
    | "import-blocked"
    | "imported"
    | "paused";
  summary: string;
  lastSearchedAt: string | null;
}

export interface DiscoverShelfView {
  id: string;
  label: string;
  description: string;
  cards: DiscoverCardView[];
  error: string | null;
  stale: boolean;
}

export interface DiscoverProviderView {
  available: boolean;
  reason: string | null;
}

/** One labelled choice in the region or language settings picker. */
export interface DiscoverLocaleOption {
  code: string;
  name: string;
}

/** `GET /api/discover/options`: the region and language vocabularies. */
export interface DiscoverOptionsResponse {
  regions: DiscoverLocaleOption[];
  languages: DiscoverLocaleOption[];
  source: "builtin" | "tmdb";
}

export interface DiscoverBrowseResponse {
  media: "movie" | "tv";
  shelves: DiscoverShelfView[];
  genres: DiscoverGenreView[];
  selectedGenre: number | null;
  region: string;
  language: string;
  tvWantDefault: "latest" | "all";
  generatedAt: string;
  provider: DiscoverProviderView;
}

export interface DiscoverSearchResponse {
  media: "movie" | "tv";
  query: string;
  selectedGenre: number | null;
  cards: DiscoverCardView[];
  generatedAt: string;
  provider: DiscoverProviderView;
}

export interface DiscoverPolicyView {
  catalogKey: string;
  mediaType: string;
  subjectKind: string;
  subjectId: string;
  tracking: string;
  favourite: boolean;
  priority: number;
  origin: string;
  reason: string | null;
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
}

export interface DiscoverMetadataView {
  catalogKey: string;
  mediaType: string;
  subjectKind: string;
  subjectId: string;
  name: string;
  sortName: string | null;
  year: number | null;
  overview: string | null;
  provider: string | null;
  providerId: string | null;
  poster: Record<string, unknown> | null;
  backdrop: Record<string, unknown> | null;
  state: string;
  updatedAt: string;
}

export interface DiscoverWantedItemView {
  id: string;
  domainId: string;
  mediaType: string;
  subjectKind: string;
  subjectId: string;
  subjectName: string;
  state: string;
  reason: string | null;
  createdAt: string;
  updatedAt: string;
  runId: string | null;
}

export interface DiscoverWantResponse {
  media: "movie" | "tv";
  tmdbId: string;
  catalogKey: string;
  title: string;
  year: number | null;
  mode: "latest" | "all" | null;
  tracking: "future" | "all";
  seasons: number[];
  policy: DiscoverPolicyView;
  before: DiscoverPolicyView | null;
  metadata: DiscoverMetadataView;
  items: DiscoverWantedItemView[];
  created: number;
  createdIds: string[];
}

export interface DiscoverDismissResponse {
  media: "movie" | "tv";
  tmdbId: string;
  catalogKey: string;
  title: string;
  dismissed: true;
  policy: DiscoverPolicyView;
  before: DiscoverPolicyView | null;
}
