/**
 * The Discover → New contract: normalised screen candidates, local state and
 * the shape of a TV Want. Provider payloads stay in the metadata module; this
 * module only carries the facts a page, the CLI and a Want action need.
 */

export type ScreenDiscoverMedia = "movie" | "tv";
export type DiscoverSubjectKind = "movie" | "series";
export const DISCOVER_CARD_STATE = {
  new: "new",
  owned: "owned",
  wanted: "wanted",
  dismissed: "dismissed",
} as const;
export type DiscoverCardState = (typeof DISCOVER_CARD_STATE)[keyof typeof DISCOVER_CARD_STATE];
export type TvWantMode = "latest" | "all";
export type TvWantTracking = "future" | "all";

export interface DiscoverGenre {
  readonly id: number;
  readonly name: string;
}

export interface DiscoverProviderStatus {
  readonly available: boolean;
  readonly reason: string | null;
}

export interface DiscoverCard {
  /** Canonical catalog key; stable across shelves and API calls. */
  readonly id: string;
  readonly mediaType: ScreenDiscoverMedia;
  readonly subjectKind: DiscoverSubjectKind;
  readonly provider: "tmdb";
  readonly providerId: string;
  readonly subjectId: string;
  readonly catalogKey: string;
  readonly title: string;
  readonly originalTitle: string | null;
  readonly year: number | null;
  /** Provider date in canonical partial ISO form ("" when unknown). */
  readonly date: string;
  readonly overview: string | null;
  readonly posterPath: string | null;
  readonly backdropPath: string | null;
  readonly genreIds: readonly number[];
  readonly genres: readonly string[];
  readonly popularity: number | null;
  readonly voteAverage: number | null;
  readonly voteCount: number | null;
  readonly originalLanguage: string | null;
  readonly state: DiscoverCardState;
}

export interface DiscoverShelf {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly cards: readonly DiscoverCard[];
  readonly error: string | null;
  readonly stale: boolean;
  readonly page: number;
  readonly totalPages: number;
  readonly hasMore: boolean;
}

export interface DiscoverBrowseResult {
  readonly media: ScreenDiscoverMedia;
  readonly shelves: readonly DiscoverShelf[];
  readonly genres: readonly DiscoverGenre[];
  readonly selectedGenre: number | null;
  readonly region: string;
  readonly language: string;
  readonly tvWantDefault: TvWantMode;
  readonly generatedAt: string;
}

export interface DiscoverSearchResult {
  readonly media: ScreenDiscoverMedia;
  readonly query: string;
  readonly selectedGenre: number | null;
  readonly cards: readonly DiscoverCard[];
  readonly page: number;
  readonly totalPages: number;
  readonly hasMore: boolean;
  readonly generatedAt: string;
}

/** One paged shelf read: the cards for `page` and the pager facts around them. */
export interface DiscoverShelfPageResult {
  readonly media: ScreenDiscoverMedia;
  readonly shelfId: string;
  readonly label: string;
  readonly description: string;
  readonly cards: readonly DiscoverCard[];
  readonly error: string | null;
  readonly stale: boolean;
  readonly page: number;
  readonly totalPages: number;
  readonly hasMore: boolean;
  readonly genres: readonly DiscoverGenre[];
  readonly selectedGenre: number | null;
  readonly region: string;
  readonly language: string;
  readonly generatedAt: string;
}

/** Local facts a candidate is checked against; the store owns how they are read. */
export interface DiscoverStateSnapshot {
  readonly ownedCatalogKeys: ReadonlySet<string>;
  readonly wantedCatalogKeys: ReadonlySet<string>;
  readonly dismissedCatalogKeys: ReadonlySet<string>;
  /**
   * Provider identity to catalog key, keyed `<provider>:<providerId>:<kind>`.
   * A library row may be keyed by TVDB while TMDB discovery names the TMDB id;
   * the alias table is what lets the two names meet without guessing a title.
   */
  readonly aliasCatalogKeys: ReadonlyMap<string, string>;
}

export function emptyDiscoverState(): DiscoverStateSnapshot {
  return {
    ownedCatalogKeys: new Set(),
    wantedCatalogKeys: new Set(),
    dismissedCatalogKeys: new Set(),
    aliasCatalogKeys: new Map(),
  };
}

export function discoverAliasKey(
  provider: string,
  providerId: string,
  subjectKind: string,
): string {
  return `${provider.toLowerCase()}:${providerId}:${subjectKind.toLowerCase()}`;
}

export interface TvWantPlan {
  readonly mode: TvWantMode;
  readonly tracking: TvWantTracking;
  readonly seasonNumbers: readonly number[];
  readonly wantedItems: readonly import("../wanted/types.js").WantedItemInput[];
}
