/**
 * The screen discovery shelves.
 *
 * Sources are TMDB lists behind the existing metadata client, so the direct
 * provider, serial throttle and payload cache are the same ones every lookup
 * uses. Each shelf is fetched and mapped separately: one failing list becomes
 * an error on that shelf, not a blank page. Results are cached in-process for a
 * short TTL and reused stale when a refresh fails.
 */

import { CONFIG } from "../config/index.js";
import { mapDiscoverGenres, mapDiscoverPage } from "./map.js";
import {
  DISCOVER_CARD_STATE,
  discoverAliasKey,
  type DiscoverBrowseResult,
  type DiscoverCard,
  type DiscoverCardState,
  type DiscoverGenre,
  type DiscoverSearchResult,
  type DiscoverShelf,
  type DiscoverShelfPageResult,
  type DiscoverStateSnapshot,
  type ScreenDiscoverMedia,
  type TvWantMode,
} from "./types.js";
import type { TmdbProvider } from "../metadata/tmdb.js";
import { messageOf } from "../errors.js";

export interface DiscoverShelfSettings {
  readonly region: string;
  readonly language: string;
  /** Swap each card's localized title for the provider's original title. */
  readonly displayOriginalTitles?: boolean;
  readonly shelfSize: number;
  readonly newSeriesDays: number;
}

export interface DiscoverBrowseOptions extends DiscoverShelfSettings {
  readonly media: ScreenDiscoverMedia;
  readonly genre?: number | null;
  readonly state: DiscoverStateSnapshot;
  readonly tvWantDefault: TvWantMode;
}

export interface DiscoverSearchOptions {
  readonly media: ScreenDiscoverMedia;
  readonly query: string;
  readonly genre?: number | null;
  readonly language: string;
  readonly displayOriginalTitles?: boolean;
  readonly limit: number;
  readonly page?: number;
  readonly state: DiscoverStateSnapshot;
}

export interface DiscoverShelfPageOptions extends DiscoverShelfSettings {
  readonly media: ScreenDiscoverMedia;
  readonly shelf: string;
  readonly page: number;
  readonly genre?: number | null;
  readonly state: DiscoverStateSnapshot;
}

export interface DiscoverServiceOptions {
  readonly tmdb: TmdbProvider;
  readonly now?: () => number;
  readonly snapshotTtlMs?: number;
}

interface ShelfDefinition {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  load(
    tmdb: TmdbProvider,
    settings: DiscoverShelfSettings,
    today: string,
    page: number,
  ): Promise<unknown>;
}

interface ShelfCacheEntry {
  readonly cards: readonly DiscoverCard[];
  readonly page: number;
  readonly totalPages: number;
  readonly at: number;
}

function addDays(isoDate: string, days: number): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  const date = new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, (day ?? 1) + days));
  return date.toISOString().slice(0, 10);
}

const MOVIE_SHELVES: readonly ShelfDefinition[] = [
  {
    id: "trending",
    label: "Trending movies",
    description: "Most viewed and searched on TMDB worldwide this week.",
    load: (tmdb, settings, _today, page) =>
      tmdb.screenTrending("movie", "week", { language: settings.language, page }),
  },
  {
    id: "in-cinemas",
    label: "In cinemas",
    description: "Films currently playing in cinemas.",
    load: (tmdb, settings, _today, page) =>
      tmdb.screenList("movie", "now_playing", {
        language: settings.language,
        page,
        ...(settings.region === "" ? {} : { region: settings.region }),
      }),
  },
  {
    id: "upcoming",
    label: "Upcoming movies",
    description: "Films arriving soon.",
    load: (tmdb, settings, _today, page) =>
      tmdb.screenList("movie", "upcoming", {
        language: settings.language,
        page,
        ...(settings.region === "" ? {} : { region: settings.region }),
      }),
  },
  {
    id: "popular",
    label: "Popular movies",
    description: "A broader look at what people are watching.",
    load: (tmdb, settings, _today, page) =>
      tmdb.screenList("movie", "popular", { language: settings.language, page }),
  },
];

const TV_SHELVES: readonly ShelfDefinition[] = [
  {
    id: "trending",
    label: "Trending shows",
    description: "Most viewed and searched on TMDB worldwide this week.",
    load: (tmdb, settings, _today, page) =>
      tmdb.screenTrending("series", "week", { language: settings.language, page }),
  },
  {
    id: "airing-today",
    label: "Airing today",
    description: "Shows with an episode today.",
    load: (tmdb, settings, _today, page) =>
      tmdb.screenList("series", "airing_today", {
        language: settings.language,
        page,
        ...(settings.region === "" ? {} : { region: settings.region }),
      }),
  },
  {
    id: "on-the-air",
    label: "On the air",
    description: "Shows currently returning episodes.",
    load: (tmdb, settings, _today, page) =>
      tmdb.screenList("series", "on_the_air", {
        language: settings.language,
        page,
        ...(settings.region === "" ? {} : { region: settings.region }),
      }),
  },
  {
    id: "new-series",
    label: "New series",
    description: "Shows whose first season is arriving.",
    load: (tmdb, settings, today, page) =>
      tmdb.screenDiscover("series", {
        sortBy: "popularity.desc",
        language: settings.language,
        page,
        ...(settings.region === "" ? {} : { region: settings.region }),
        firstAirDateGte: today,
        firstAirDateLte: addDays(today, settings.newSeriesDays),
        voteCountGte: 1,
      }),
  },
  {
    id: "popular",
    label: "Popular shows",
    description: "A broader look at what people are watching.",
    load: (tmdb, settings, _today, page) =>
      tmdb.screenList("series", "popular", { language: settings.language, page }),
  },
];

function shelvesFor(media: ScreenDiscoverMedia): readonly ShelfDefinition[] {
  return media === "movie" ? MOVIE_SHELVES : TV_SHELVES;
}

/** The public facts of one shelf, so a route can refuse an unknown id first. */
export function discoverShelfInfo(
  media: ScreenDiscoverMedia,
  shelfId: string,
): { readonly id: string; readonly label: string; readonly description: string } | null {
  const definition = shelvesFor(media).find((entry) => entry.id === shelfId);
  return definition === undefined
    ? null
    : { id: definition.id, label: definition.label, description: definition.description };
}

export function discoverStateOf(
  card: Pick<DiscoverCard, "catalogKey" | "provider" | "providerId" | "subjectKind">,
  snapshot: DiscoverStateSnapshot,
): DiscoverCardState {
  const keys = new Set<string>([card.catalogKey]);
  const alias = snapshot.aliasCatalogKeys.get(
    discoverAliasKey(card.provider, card.providerId, card.subjectKind),
  );
  if (alias !== undefined) keys.add(alias);
  for (const key of keys) {
    if (snapshot.ownedCatalogKeys.has(key)) return DISCOVER_CARD_STATE.owned;
  }
  for (const key of keys) {
    if (snapshot.dismissedCatalogKeys.has(key)) return DISCOVER_CARD_STATE.dismissed;
  }
  for (const key of keys) {
    if (snapshot.wantedCatalogKeys.has(key)) return DISCOVER_CARD_STATE.wanted;
  }
  return DISCOVER_CARD_STATE.new;
}

function visibleCards(
  cards: readonly DiscoverCard[],
  state: DiscoverStateSnapshot,
  genre: number | null,
  limit: number,
): DiscoverCard[] {
  const seen = new Set<string>();
  const out: DiscoverCard[] = [];
  for (const card of cards) {
    if (seen.has(card.catalogKey)) continue;
    seen.add(card.catalogKey);
    const cardState = discoverStateOf(card, state);
    if (cardState === DISCOVER_CARD_STATE.owned || cardState === DISCOVER_CARD_STATE.dismissed) continue;
    if (genre !== null && !card.genreIds.includes(genre)) continue;
    out.push({ ...card, state: cardState });
    if (out.length >= limit) break;
  }
  return out;
}

function displayedCards(
  cards: readonly DiscoverCard[],
  displayOriginalTitles: boolean | undefined,
): readonly DiscoverCard[] {
  if (displayOriginalTitles !== true) return cards;
  return cards.map((card) =>
    card.originalTitle !== null &&
    card.originalTitle.trim() !== "" &&
    card.originalTitle !== card.title
      ? { ...card, title: card.originalTitle }
      : card,
  );
}

export class ScreenDiscoverService {
  private readonly tmdb: TmdbProvider;
  private readonly now: () => number;
  private readonly snapshotTtlMs: number;
  private readonly cache = new Map<string, ShelfCacheEntry>();
  private readonly genreCache = new Map<string, { readonly genres: DiscoverGenre[]; readonly at: number }>();

  constructor(options: DiscoverServiceOptions) {
    this.tmdb = options.tmdb;
    this.now = options.now ?? Date.now;
    this.snapshotTtlMs = options.snapshotTtlMs ?? CONFIG.discover.snapshotTtlMs.default;
  }

  private async genresFor(
    media: ScreenDiscoverMedia,
    language: string,
  ): Promise<DiscoverGenre[]> {
    const key = `${media}:${language}`;
    const cached = this.genreCache.get(key);
    const now = this.now();
    if (cached !== undefined && this.snapshotTtlMs > 0 && now - cached.at < this.snapshotTtlMs) {
      return cached.genres;
    }
    try {
      const payload = await this.tmdb.screenGenres(
        media === "movie" ? "movie" : "series",
        language,
      );
      const genres = mapDiscoverGenres(payload);
      this.genreCache.set(key, { genres, at: now });
      return genres;
    } catch {
      return cached?.genres ?? [];
    }
  }

  private async loadShelf(
    definition: ShelfDefinition,
    media: ScreenDiscoverMedia,
    settings: DiscoverShelfSettings,
    genreMap: ReadonlyMap<number, string>,
    page: number,
    genre: number | null,
  ): Promise<{
    cards: readonly DiscoverCard[];
    page: number;
    totalPages: number;
    stale: boolean;
    error: string | null;
  }> {
    const key = JSON.stringify([
      media,
      definition.id,
      settings.region,
      settings.language,
      settings.newSeriesDays,
      page,
      genre,
    ]);
    const cached = this.cache.get(key);
    const now = this.now();
    if (cached !== undefined && this.snapshotTtlMs > 0 && now - cached.at < this.snapshotTtlMs) {
      return {
        cards: cached.cards,
        page: cached.page,
        totalPages: cached.totalPages,
        stale: false,
        error: null,
      };
    }
    try {
      const today = new Date(now).toISOString().slice(0, 10);
      // A genre-filtered page comes from TMDB's discover endpoint so TMDB's own
      // genre filter fills the page; the fixed lists and trending do not accept
      // a genre parameter and used to be filtered after the fact, which left
      // most of the shelf empty.
      const payload =
        genre === null
          ? await definition.load(this.tmdb, settings, today, page)
          : await this.tmdb.screenDiscover(media === "movie" ? "movie" : "series", {
              sortBy: "popularity.desc",
              language: settings.language,
              page,
              withGenres: String(genre),
              ...(settings.region === "" ? {} : { region: settings.region }),
            });
      const mapped = mapDiscoverPage(
        media,
        payload,
        `TMDB ${definition.id} payload`,
        genreMap,
      );
      this.cache.set(key, {
        cards: mapped.cards,
        page: mapped.page,
        totalPages: mapped.totalPages,
        at: now,
      });
      return {
        cards: mapped.cards,
        page: mapped.page,
        totalPages: mapped.totalPages,
        stale: false,
        error: null,
      };
    } catch (error) {
      const message = messageOf(error);
      if (cached !== undefined) {
        return {
          cards: cached.cards,
          page: cached.page,
          totalPages: cached.totalPages,
          stale: true,
          error: message,
        };
      }
      return { cards: [], page, totalPages: 1, stale: false, error: message };
    }
  }

  async browse(options: DiscoverBrowseOptions): Promise<DiscoverBrowseResult> {
    const genres = await this.genresFor(options.media, options.language);
    const genreMap = new Map(genres.map((genre) => [genre.id, genre.name] as const));
    const settings: DiscoverShelfSettings = {
      region: options.region,
      language: options.language,
      shelfSize: options.shelfSize,
      newSeriesDays: options.newSeriesDays,
    };
    const shelves: DiscoverShelf[] = [];
    for (const definition of shelvesFor(options.media)) {
      const loaded = await this.loadShelf(definition, options.media, settings, genreMap, 1, null);
      shelves.push({
        id: definition.id,
        label: definition.label,
        description: definition.description,
        cards: visibleCards(
          displayedCards(loaded.cards, options.displayOriginalTitles),
          options.state,
          options.genre ?? null,
          options.shelfSize,
        ),
        error: loaded.error,
        stale: loaded.stale,
        page: loaded.page,
        totalPages: loaded.totalPages,
        hasMore: loaded.totalPages > loaded.page,
      });
    }
    return {
      media: options.media,
      shelves,
      genres,
      selectedGenre: options.genre ?? null,
      region: options.region,
      language: options.language,
      tvWantDefault: options.tvWantDefault,
      generatedAt: new Date(this.now()).toISOString(),
    };
  }

  /** One page of one shelf, for the discover page's infinite scroll. */
  async shelfPage(options: DiscoverShelfPageOptions): Promise<DiscoverShelfPageResult> {
    const definition = shelvesFor(options.media).find((entry) => entry.id === options.shelf);
    if (definition === undefined) {
      throw new TypeError(`unknown ${options.media} shelf: ${options.shelf}`);
    }
    if (!Number.isInteger(options.page) || options.page < 1 || options.page > 500) {
      throw new RangeError("page must be an integer between 1 and 500");
    }
    const genres = await this.genresFor(options.media, options.language);
    const genreMap = new Map(genres.map((genre) => [genre.id, genre.name] as const));
    const settings: DiscoverShelfSettings = {
      region: options.region,
      language: options.language,
      shelfSize: options.shelfSize,
      newSeriesDays: options.newSeriesDays,
    };
    const genre = options.genre ?? null;
    const loaded = await this.loadShelf(
      definition,
      options.media,
      settings,
      genreMap,
      options.page,
      genre,
    );
    return {
      media: options.media,
      shelfId: definition.id,
      label: definition.label,
      description: definition.description,
      cards: visibleCards(
        displayedCards(loaded.cards, options.displayOriginalTitles),
        options.state,
        null,
        loaded.cards.length,
      ),
      error: loaded.error,
      stale: loaded.stale,
      page: loaded.page,
      totalPages: loaded.totalPages,
      hasMore: loaded.totalPages > loaded.page,
      genres,
      selectedGenre: genre,
      region: options.region,
      language: options.language,
      generatedAt: new Date(this.now()).toISOString(),
    };
  }

  async search(options: DiscoverSearchOptions): Promise<DiscoverSearchResult> {
    const query = options.query.trim();
    if (query === "") throw new TypeError("a discover search needs a non-empty query");
    const page = options.page ?? 1;
    if (!Number.isInteger(page) || page < 1 || page > 500) {
      throw new RangeError("page must be an integer between 1 and 500");
    }
    const genres = await this.genresFor(options.media, options.language);
    const genreMap = new Map(genres.map((genre) => [genre.id, genre.name] as const));
    const payload = await this.tmdb.screenSearch(
      options.media === "movie" ? "movie" : "series",
      query,
      options.language,
      page,
    );
    const mapped = mapDiscoverPage(options.media, payload, "TMDB search payload", genreMap);
    return {
      media: options.media,
      query,
      selectedGenre: options.genre ?? null,
      cards: visibleCards(
        displayedCards(mapped.cards, options.displayOriginalTitles),
        options.state,
        options.genre ?? null,
        options.limit,
      ),
      page: mapped.page,
      totalPages: mapped.totalPages,
      hasMore: mapped.totalPages > mapped.page,
      generatedAt: new Date(this.now()).toISOString(),
    };
  }
}
