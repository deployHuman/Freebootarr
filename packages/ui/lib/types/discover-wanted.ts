import type { DecisionQuality } from "./decisions-events";

/** Discover → New. Mirrors `packages/cli/src/wire/discover.ts`. */

export interface DiscoverGenreView {
  id: number;
  name: string;
}

export interface TitleCastMemberView {
  id: string | null;
  name: string;
  character: string | null;
  order: number | null;
  profilePath: string | null;
}

export interface TitleSeasonView {
  seasonNumber: number;
  name: string | null;
  overview: string | null;
  airDate: string | null;
  episodeCount: number | null;
  posterPath: string | null;
}

export interface TitleCollectionView {
  id: string;
  name: string;
  overview: string | null;
}

/** Screen facts shared by the Discover details route and the Library metadata cache. */
export interface ScreenTitleFactsView {
  tagline: string | null;
  certification: string | null;
  releaseDate: string | null;
  endDate: string | null;
  status: string | null;
  homepage: string | null;
  countries: string[];
  studios: string[];
  directors: string[];
  writers: string[];
  creators: string[];
  keywords: string[];
  cast: TitleCastMemberView[];
  seasons: TitleSeasonView[];
  collection: TitleCollectionView | null;
  imdbId: string | null;
  tmdbId: string | null;
  tvdbId: string | null;
}

export interface DiscoverTitleDetails extends ScreenTitleFactsView {
  catalogKey: string;
  mediaType: "movie" | "tv";
  provider: "tmdb";
  providerId: string;
  subjectKind: "movie" | "series";
  subjectId: string;
  title: string;
  originalTitle: string | null;
  year: number | null;
  overview: string | null;
  genres: string[];
  runtimeMinutes: number | null;
  posterPath: string | null;
  backdropPath: string | null;
  logoPath: string | null;
  backdrops: string[];
  logos: string[];
  state: "new" | "owned" | "wanted" | "dismissed";
  wantedStatus?: DiscoverCardWantedStatus;
  recommendations: DiscoverCardView[];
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
  phase: WantedStatusPhase;
  summary: string;
  lastSearchedAt: string | null;
}

export type WantedStatusPhase =
  | "not-searched"
  | "not-released"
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

export interface WantedStatusReason {
  gate: string;
  message: string;
  count: number;
}

export interface WantedAcquireStatus {
  phase: WantedStatusPhase;
  summary: string;
  detail: string | null;
  lastSearchedAt: string | null;
  considered: number;
  approved: number;
  rejected: number;
  deferred: number;
  reasons: WantedStatusReason[];
  decisionId: number | null;
  grabId: string | null;
  grabState: string | null;
  nextRetryAt: string | null;
}

export interface WantedAcquireCandidateGrabView {
  grabId: string;
  state: string;
  clientId: string | null;
  clientItemId?: string | null;
}

export interface WantedAcquireCandidatePreview {
  indexerId: string;
  indexerName: string | null;
  guid: string;
  infoHash: string | null;
  title: string;
  sizeBytes: number | null;
  seeders: number | null;
  quality: Record<string, unknown>;
  rating: DecisionQuality | null;
  outcome: "approved" | "rejected" | "deferred";
  gate: string | null;
  reason: string | null;
  reasonCode: string | null;
  reasonSource: string | null;
  grabbed: WantedAcquireCandidateGrabView | null;
  inClient: boolean;
}

export interface WantedAcquireItemReportView {
  wantedId: string;
  subjectId: string;
  subjectName: string;
  mediaType: string;
  outcome: "grabbed" | "preview" | "no_match" | "refused" | "error" | "skipped";
  reason: string | null;
  considered: number;
  approved: number;
  rejected: number;
  deferred: number;
  decisionId: number | null;
  grabId: string | null;
  release: string | null;
  selected: WantedAcquireCandidatePreview | null;
  candidates: WantedAcquireCandidatePreview[];
}

export interface WantedAcquireReportView {
  wired: boolean;
  reason?: string;
  runId: string;
  dryRun: boolean;
  items: WantedAcquireItemReportView[];
  totals: {
    processed: number;
    grabbed: number;
    previewed: number;
    noMatch: number;
    refused: number;
    errors: number;
    skipped: number;
  };
}

export interface WantedCandidateGrabResponse {
  dryRun: boolean;
  decisionId: number | null;
  overrideUsed: boolean;
  preview: {
    title: string;
    qualityLabel: string;
    approved: boolean;
    overrideRequired: boolean;
    gate: string | null;
    reason: string | null;
    reasonCode: string | null;
    reasonSource: string | null;
    grabbed: WantedAcquireCandidateGrabView | null;
    inClient: boolean;
  };
  grab: {
    id: string;
    state: string;
    clientId: string | null;
    clientItemId: string | null;
    endReason: string | null;
    endReasonLabel?: string | null;
    endReasonHint?: string | null;
    decisionId: number;
  } | null;
}

export interface DiscoverShelfView {
  id: string;
  label: string;
  description: string;
  cards: DiscoverCardView[];
  error: string | null;
  stale: boolean;
  page: number;
  totalPages: number;
  hasMore: boolean;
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
  page: number;
  totalPages: number;
  hasMore: boolean;
  generatedAt: string;
  provider: DiscoverProviderView;
}

export interface DiscoverShelfPageResponse {
  media: "movie" | "tv";
  shelfId: string;
  label: string;
  description: string;
  cards: DiscoverCardView[];
  error: string | null;
  stale: boolean;
  page: number;
  totalPages: number;
  hasMore: boolean;
  genres: DiscoverGenreView[];
  selectedGenre: number | null;
  region: string;
  language: string;
  generatedAt: string;
  provider: DiscoverProviderView;
}

export type DiscoverAvailabilityOutcome = "not-released" | "available" | "below-quality" | "none";

export interface DiscoverAvailabilityCandidateView {
  indexerId: string;
  indexerName: string | null;
  guid: string;
  infoHash: string | null;
  title: string;
  sizeBytes: number | null;
  seeders: number | null;
  quality: Record<string, unknown>;
  rating: DecisionQuality | null;
  outcome: "approved" | "rejected" | "deferred";
  gate: string | null;
  reason: string | null;
  reasonCode: string | null;
  reasonSource: string | null;
  grabbed: { grabId: string; state: string; clientId: string | null; clientItemId?: string | null } | null;
  inClient: boolean;
}

export interface DiscoverAvailabilityItemView {
  season: number | null;
  subjectId: string;
  subjectName: string;
  outcome: DiscoverAvailabilityOutcome;
  considered: number;
  approved: number;
  rejected: number;
  deferred: number;
  candidates: DiscoverAvailabilityCandidateView[];
  note: string | null;
}

export interface DiscoverAvailabilityResponse {
  media: "movie" | "tv";
  tmdbId: string;
  catalogKey: string;
  title: string;
  releaseDate: string | null;
  released: boolean;
  outcome: DiscoverAvailabilityOutcome;
  items: DiscoverAvailabilityItemView[];
  note: string | null;
  generatedAt: string;
}

export interface DiscoverFetchResponse extends WantedCandidateGrabResponse {
  wantedId: string;
  catalogKey: string;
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
  reasonCode?: string | null;
  originalTitle?: string | null;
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
