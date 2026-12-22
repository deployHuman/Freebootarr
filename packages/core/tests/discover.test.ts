import { test } from "node:test";
import assert from "node:assert/strict";

import {
  cardFromScreenTitle,
  discoverAliasKey,
  discoverMetadataForTitle,
  discoverStateOf,
  mapDiscoverCard,
  mapDiscoverGenres,
  mapDiscoverResults,
  mapScreenSeasonsFromPayload,
  mapScreenTitle,
  planMovieWant,
  planTvWant,
  ScreenDiscoverService,
  TmdbProvider,
  tvWantSeasons,
  type DiscoverCard,
  type DiscoverStateSnapshot,
  type ScreenSeason,
  type SubjectMetadataRecord,
  type TmdbFetchLike,
} from "../src/index.js";

const API_KEY = "test-api-key-0123456789";
const NOW = "2026-12-04T12:00:00.000Z";
const NOW_MS = Date.parse(NOW);

function movieEntry(id: number, title: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    title,
    original_title: title,
    release_date: "2026-01-02",
    overview: `${title} overview`,
    poster_path: `/${id}-poster.jpg`,
    backdrop_path: `/${id}-backdrop.jpg`,
    genre_ids: [28],
    popularity: 10,
    vote_average: 7.5,
    vote_count: 100,
    original_language: "en",
    adult: false,
    ...overrides,
  };
}

function tvEntry(id: number, name: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name,
    original_name: name,
    first_air_date: "2026-02-03",
    overview: `${name} overview`,
    poster_path: `/${id}-poster.jpg`,
    backdrop_path: `/${id}-backdrop.jpg`,
    genre_ids: [18],
    popularity: 12,
    vote_average: 8,
    vote_count: 50,
    original_language: "en",
    adult: false,
    ...overrides,
  };
}

test("TMDB screen list results map into Discover cards and drop adult titles", () => {
  const genreNames = new Map([[28, "Action"], [878, "Science Fiction"]]);
  const cards = mapDiscoverResults(
    "movie",
    {
      results: [
        movieEntry(603, "The Matrix", {
          genre_ids: [28],
          genres: [{ id: 878, name: "Science Fiction" }],
        }),
        movieEntry(604, "Adult", { adult: true }),
      ],
    },
    "test payload",
    genreNames,
  );
  assert.equal(cards.length, 1);
  const card = cards[0];
  assert.ok(card);
  assert.equal(card.catalogKey, "movie:movie:tmdb:603");
  assert.equal(card.subjectKind, "movie");
  assert.equal(card.subjectId, "tmdb:603");
  assert.equal(card.title, "The Matrix");
  assert.equal(card.year, 2026);
  assert.equal(card.date, "2026-01-02");
  assert.deepEqual(card.genreIds, [28, 878]);
  assert.deepEqual(card.genres, ["Science Fiction", "Action"]);
  assert.equal(card.posterPath, "/603-poster.jpg");
  assert.equal(card.state, "new");

  const tv = mapDiscoverCard("tv", tvEntry(1399, "Game of Thrones"), "tv payload");
  assert.ok(tv);
  assert.equal(tv.subjectKind, "series");
  assert.equal(tv.catalogKey, "tv:series:tmdb:1399");
  assert.equal(tv.year, 2026);

  assert.throws(
    () => mapDiscoverCard("movie", movieEntry(1, "Bad", { release_date: 5 }), "bad"),
    /release_date must be a string/,
  );
  assert.throws(
    () => mapDiscoverCard("movie", { id: 0, title: "Broken" }, "bad"),
    /id must be a positive integer/,
  );
  assert.deepEqual(mapDiscoverGenres({ genres: [{ id: 28, name: "Action" }] }), [
    { id: 28, name: "Action" },
  ]);
});

test("TMDB list, trending, discover, genre and search calls send the documented query", async () => {
  const requests: URL[] = [];
  const fetchImpl: TmdbFetchLike = async (input) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    requests.push(url);
    if (url.pathname.endsWith("/genre/movie/list") || url.pathname.endsWith("/genre/tv/list")) {
      return new Response(JSON.stringify({ genres: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ results: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const provider = new TmdbProvider({
    apiKey: API_KEY,
    fetch: fetchImpl,
    requestIntervalMs: 0,
    now: () => NOW_MS,
  });

  await provider.screenTrending("movie", "week", { language: "sv-SE" });
  assert.equal(requests.at(-1)?.pathname, "/3/trending/movie/week");
  assert.equal(requests.at(-1)?.searchParams.get("language"), "sv-SE");
  assert.equal(requests.at(-1)?.searchParams.get("page"), "1");

  await provider.screenList("movie", "now_playing", { region: "se", language: "en-GB" });
  assert.equal(requests.at(-1)?.pathname, "/3/movie/now_playing");
  assert.equal(requests.at(-1)?.searchParams.get("region"), "SE");
  assert.equal(requests.at(-1)?.searchParams.get("language"), "en-GB");

  await provider.screenList("series", "airing_today", { region: "US" });
  assert.equal(requests.at(-1)?.pathname, "/3/tv/airing_today");
  assert.equal(requests.at(-1)?.searchParams.get("region"), "US");

  await provider.screenDiscover("series", {
    sortBy: "popularity.desc",
    firstAirDateGte: "2026-12-01",
    firstAirDateLte: "2027-03-01",
    voteCountGte: 1,
    withGenres: "18,35",
    region: "SE",
  });
  const discover = requests.at(-1);
  assert.equal(discover?.pathname, "/3/discover/tv");
  assert.equal(discover?.searchParams.get("include_adult"), "false");
  assert.equal(discover?.searchParams.get("sort_by"), "popularity.desc");
  assert.equal(discover?.searchParams.get("first_air_date.gte"), "2026-12-01");
  assert.equal(discover?.searchParams.get("first_air_date.lte"), "2027-03-01");
  assert.equal(discover?.searchParams.get("vote_count.gte"), "1");
  assert.equal(discover?.searchParams.get("with_genres"), "18,35");
  assert.equal(discover?.searchParams.get("region"), "SE");

  await provider.screenGenres("movie", "fr-FR");
  assert.equal(requests.at(-1)?.pathname, "/3/genre/movie/list");
  assert.equal(requests.at(-1)?.searchParams.get("language"), "fr-FR");

  await provider.screenSearch("series", "  Andor ", "de-DE");
  assert.equal(requests.at(-1)?.pathname, "/3/search/tv");
  assert.equal(requests.at(-1)?.searchParams.get("query"), "Andor");
  assert.equal(requests.at(-1)?.searchParams.get("language"), "de-DE");
  assert.equal(requests.at(-1)?.searchParams.get("page"), "1");
});

function stateOf(overrides: Partial<DiscoverStateSnapshot> = {}): DiscoverStateSnapshot {
  return {
    ownedCatalogKeys: new Set(),
    wantedCatalogKeys: new Set(),
    dismissedCatalogKeys: new Set(),
    aliasCatalogKeys: new Map(),
    ...overrides,
  };
}

test("discover state is owned > dismissed > wanted, including aliases", () => {
  const card = mapDiscoverCard("movie", movieEntry(99, "Aliased"), "card");
  assert.ok(card);
  const snapshot = stateOf({
    ownedCatalogKeys: new Set(["movie:movie:tvdb:99"]),
    aliasCatalogKeys: new Map([[discoverAliasKey("tmdb", "99", "movie"), "movie:movie:tvdb:99"]]),
  });
  assert.equal(discoverStateOf(card, snapshot), "owned");

  const wanted = stateOf({
    ownedCatalogKeys: new Set(),
    dismissedCatalogKeys: new Set([card.catalogKey]),
    wantedCatalogKeys: new Set([card.catalogKey]),
  });
  assert.equal(discoverStateOf(card, wanted), "dismissed");

  const wantedOnly = stateOf({ wantedCatalogKeys: new Set([card.catalogKey]) });
  assert.equal(discoverStateOf(card, wantedOnly), "wanted");
  assert.equal(discoverStateOf(card, stateOf()), "new");
});

interface StubBehaviour {
  genres?: unknown;
  trending?: unknown;
  lists?: Readonly<Record<string, unknown>>;
  search?: unknown;
  fail?: ReadonlySet<string>;
}

function stubTmdb(behaviour: StubBehaviour) {
  const calls: string[] = [];
  const fail = (key: string): void => {
    if (behaviour.fail?.has(key) === true) throw new Error(`${key} is down`);
  };
  const stub = {
    async screenGenres(kind: string, language?: string): Promise<unknown> {
      calls.push(`genres:${kind}:${language ?? ""}`);
      fail("genres");
      return behaviour.genres ?? { genres: [] };
    },
    async screenTrending(kind: string, window: string, options?: { language?: string }): Promise<unknown> {
      calls.push(`trending:${kind}:${window}:${options?.language ?? ""}`);
      fail(`trending:${kind}`);
      return behaviour.trending ?? { results: [] };
    },
    async screenList(kind: string, list: string, options?: { region?: string; language?: string }): Promise<unknown> {
      calls.push(`list:${kind}:${list}:${options?.region ?? ""}:${options?.language ?? ""}`);
      fail(`list:${kind}:${list}`);
      return behaviour.lists?.[`${kind}:${list}`] ?? { results: [] };
    },
    async screenDiscover(kind: string, options?: { firstAirDateGte?: string; firstAirDateLte?: string }): Promise<unknown> {
      calls.push(`discover:${kind}:${options?.firstAirDateGte ?? ""}:${options?.firstAirDateLte ?? ""}`);
      fail(`discover:${kind}`);
      return { results: [] };
    },
    async screenSearch(kind: string, term: string, language?: string): Promise<unknown> {
      calls.push(`search:${kind}:${term}:${language ?? ""}`);
      fail(`search:${kind}`);
      return behaviour.search ?? { results: [] };
    },
  };
  return { tmdb: stub as unknown as TmdbProvider, calls };
}

test("browse annotates state, hides owned/dismissed, filters genre, limits shelves and caches", async () => {
  const movie = (id: number, overrides: Record<string, unknown> = {}) =>
    movieEntry(id, `Movie ${id}`, overrides);
  const { tmdb, calls } = stubTmdb({
    genres: { genres: [{ id: 28, name: "Action" }, { id: 18, name: "Drama" }] },
    trending: {
      results: [
        movie(1),
        movie(2),
        movie(3),
        movie(4),
        movie(5, { adult: true }),
        movie(6, { genre_ids: [18] }),
        movie(99),
      ],
    },
    lists: {
      "movie:now_playing": { results: [movie(2), movie(4)] },
      "movie:upcoming": { results: [movie(7)] },
      "movie:popular": { results: [movie(8)] },
    },
  });
  let now = NOW_MS;
  const service = new ScreenDiscoverService({ tmdb, now: () => now, snapshotTtlMs: 60_000 });
  const snapshot = stateOf({
    ownedCatalogKeys: new Set(["movie:movie:tmdb:2", "movie:movie:tvdb:99"]),
    dismissedCatalogKeys: new Set(["movie:movie:tmdb:3"]),
    wantedCatalogKeys: new Set(["movie:movie:tmdb:4"]),
    aliasCatalogKeys: new Map([[discoverAliasKey("tmdb", "99", "movie"), "movie:movie:tvdb:99"]]),
  });

  const result = await service.browse({
    media: "movie",
    region: "SE",
    language: "en-US",
    shelfSize: 10,
    newSeriesDays: 90,
    tvWantDefault: "latest",
    state: snapshot,
  });
  assert.equal(result.shelves.length, 4);
  assert.deepEqual(result.shelves.map((shelf) => shelf.id), [
    "trending",
    "in-cinemas",
    "upcoming",
    "popular",
  ]);
  assert.deepEqual(result.genres, [{ id: 28, name: "Action" }, { id: 18, name: "Drama" }]);
  const trending = result.shelves[0];
  assert.ok(trending);
  assert.deepEqual(
    trending.cards.map((card) => card.providerId),
    ["1", "4", "6"],
  );
  assert.equal(trending.cards.find((card) => card.providerId === "4")?.state, "wanted");
  assert.equal(trending.cards.find((card) => card.providerId === "1")?.state, "new");
  // The in-cinemas shelf only had owned/wanted hits, so one card remains.
  assert.deepEqual(result.shelves[1]?.cards.map((card) => card.providerId), ["4"]);

  const filtered = await service.browse({
    media: "movie",
    genre: 18,
    region: "SE",
    language: "en-US",
    shelfSize: 1,
    newSeriesDays: 90,
    tvWantDefault: "latest",
    state: snapshot,
  });
  const filteredTrending = filtered.shelves[0];
  assert.ok(filteredTrending);
  assert.ok(filteredTrending.cards.length <= 1);
  assert.equal(filteredTrending.cards[0]?.providerId, "6");
  assert.equal(filtered.selectedGenre, 18);

  const cachedCalls = calls.length;
  now += 1000;
  await service.browse({
    media: "movie",
    region: "SE",
    language: "en-US",
    shelfSize: 1,
    newSeriesDays: 90,
    tvWantDefault: "latest",
    state: snapshot,
  });
  assert.equal(calls.length, cachedCalls, "a fresh snapshot is reused");
});

test("a failed shelf returns cached cards stale, or an error with no cache", async () => {
  const base = {
    genres: { genres: [{ id: 28, name: "Action" }] },
    trending: { results: [movieEntry(1, "One")] },
    lists: {
      "movie:now_playing": { results: [movieEntry(2, "Two")] },
      "movie:upcoming": { results: [movieEntry(3, "Three")] },
      "movie:popular": { results: [movieEntry(4, "Four")] },
    },
  };
  let now = NOW_MS;
  const failures = new Set<string>();
  const stub = stubTmdb({ ...base, fail: failures });
  const service = new ScreenDiscoverService({
    tmdb: stub.tmdb,
    now: () => now,
    snapshotTtlMs: 1000,
  });
  const options = {
    media: "movie" as const,
    region: "",
    language: "en-US",
    shelfSize: 10,
    newSeriesDays: 90,
    tvWantDefault: "latest" as const,
    state: stateOf(),
  };
  const primed = await service.browse(options);
  assert.equal(primed.shelves.find((shelf) => shelf.id === "popular")?.error, null);
  assert.equal(primed.shelves.find((shelf) => shelf.id === "popular")?.cards.length, 1);

  failures.add("list:movie:popular");
  now += 5000;
  const stale = await service.browse(options);
  const popular = stale.shelves.find((shelf) => shelf.id === "popular");
  assert.equal(popular?.stale, true);
  assert.match(popular?.error ?? "", /popular is down/);
  assert.equal(popular?.cards.length, 1);

  // A shelf that fails before it ever had a snapshot has nothing to fall back
  // to: the error is reported on that shelf, not as an empty success.
  const uncachedStub = stubTmdb({
    ...base,
    fail: new Set(["list:movie:upcoming"]),
  });
  const uncachedService = new ScreenDiscoverService({
    tmdb: uncachedStub.tmdb,
    now: () => now,
  });
  const uncached = await uncachedService.browse(options);
  const upcoming = uncached.shelves.find((shelf) => shelf.id === "upcoming");
  assert.equal(upcoming?.stale, false);
  assert.match(upcoming?.error ?? "", /upcoming is down/);
  assert.equal(upcoming?.cards.length, 0);
});

test("search maps hits, applies state and genre filters, and passes language", async () => {
  const { tmdb, calls } = stubTmdb({
    genres: { genres: [{ id: 28, name: "Action" }, { id: 18, name: "Drama" }] },
    search: {
      results: [
        movieEntry(1, "One"),
        movieEntry(2, "Two"),
        movieEntry(3, "Three", { genre_ids: [18] }),
      ],
    },
  });
  const service = new ScreenDiscoverService({ tmdb, now: () => NOW_MS });
  const result = await service.search({
    media: "movie",
    query: "  matrix ",
    genre: null,
    language: "en-US",
    limit: 2,
    state: stateOf({ ownedCatalogKeys: new Set(["movie:movie:tmdb:2"]) }),
  });
  assert.equal(result.query, "matrix");
  assert.deepEqual(result.cards.map((card) => card.providerId), ["1", "3"]);
  assert.ok(calls.includes("search:movie:matrix:en-US"));
  assert.ok(calls.includes("genres:movie:en-US"));

  const filtered = await service.search({
    media: "movie",
    query: "matrix",
    genre: 18,
    language: "en-US",
    limit: 10,
    state: stateOf(),
  });
  assert.deepEqual(filtered.cards.map((card) => card.providerId), ["3"]);
});

test("displayOriginalTitles shows the original title while keeping the localized one for lookups", async () => {
  const { tmdb } = stubTmdb({
    search: {
      results: [movieEntry(1, "Hot Shots! Höjdarna!", { original_title: "Hot Shots!" })],
    },
  });
  const service = new ScreenDiscoverService({ tmdb, now: () => NOW_MS });
  const localized = await service.search({
    media: "movie",
    query: "hot shots",
    language: "sv-SE",
    limit: 10,
    state: stateOf(),
  });
  assert.equal(localized.cards[0]?.title, "Hot Shots! Höjdarna!");
  const original = await service.search({
    media: "movie",
    query: "hot shots",
    language: "sv-SE",
    displayOriginalTitles: true,
    limit: 10,
    state: stateOf(),
  });
  assert.equal(original.cards[0]?.title, "Hot Shots!");
  assert.equal(original.cards[0]?.originalTitle, "Hot Shots!");
});

test("TV Want selects the latest aired season by default and every aired season on request", () => {
  const seasons: ScreenSeason[] = [
    {
      seriesId: "1399",
      seasonNumber: 0,
      name: "Specials",
      overview: null,
      airDate: "2011-01-01",
      episodeCount: 2,
      poster: null,
    },
    {
      seriesId: "1399",
      seasonNumber: 1,
      name: "Season 1",
      overview: null,
      airDate: "2011-04-17",
      episodeCount: 10,
      poster: null,
    },
    {
      seriesId: "1399",
      seasonNumber: 2,
      name: "Season 2",
      overview: null,
      airDate: "2012-04-01",
      episodeCount: 10,
      poster: null,
    },
    {
      seriesId: "1399",
      seasonNumber: 3,
      name: "Season 3",
      overview: null,
      airDate: "2027-04-01",
      episodeCount: 10,
      poster: null,
    },
    {
      seriesId: "1399",
      seasonNumber: 4,
      name: "TBA",
      overview: null,
      airDate: null,
      episodeCount: null,
      poster: null,
    },
  ];
  assert.deepEqual(tvWantSeasons(seasons, "latest", NOW), [2]);
  assert.deepEqual(tvWantSeasons(seasons, "all", NOW), [1, 2]);

  const baseSeason = seasons[1];
  assert.ok(baseSeason);
  const undated: ScreenSeason[] = [
    { ...baseSeason, seasonNumber: 1, airDate: null, episodeCount: 8 },
    { ...baseSeason, seasonNumber: 2, airDate: null, episodeCount: 0 },
    { ...baseSeason, seasonNumber: 3, airDate: null, episodeCount: null },
  ];
  assert.deepEqual(tvWantSeasons(undated, "latest", NOW), [3]);
  assert.deepEqual(tvWantSeasons(undated, "all", NOW), [1, 3]);

  const raw = {
    id: 1399,
    name: "Game of Thrones",
    first_air_date: "2011-04-17",
    seasons: seasons.map((season) => ({
      season_number: season.seasonNumber,
      name: season.name,
      air_date: season.airDate,
      episode_count: season.episodeCount,
      poster_path: null,
    })),
  };
  const title = mapScreenTitle("series", raw);
  const card = cardFromScreenTitle(title);
  assert.equal(card.title, "Game of Thrones");
  assert.equal(card.mediaType, "tv");
  assert.equal(card.subjectKind, "series");

  const parsedSeasons = mapScreenSeasonsFromPayload("1399", raw);
  const latest = planTvWant(card, parsedSeasons, "latest", NOW);
  assert.equal(latest.mode, "latest");
  assert.equal(latest.tracking, "future");
  assert.deepEqual(latest.seasonNumbers, [2]);
  assert.equal(latest.wantedItems.length, 1);
  assert.equal(latest.wantedItems[0]?.domainId, "tv.episode");
  assert.equal(latest.wantedItems[0]?.subjectKind, "episode");
  assert.equal(latest.wantedItems[0]?.subjectId, "tmdb:1399:s2");
  assert.equal(latest.wantedItems[0]?.subjectName, "Game of Thrones S2");
  assert.equal(latest.wantedItems[0]?.state, "wanted");

  const all = planTvWant(card, parsedSeasons, "all", NOW);
  assert.equal(all.tracking, "all");
  assert.deepEqual(all.seasonNumbers, [1, 2]);
  assert.deepEqual(
    all.wantedItems.map((item) => item.subjectId),
    ["tmdb:1399:s1", "tmdb:1399:s2"],
  );
  const best = planTvWant(card, parsedSeasons, "all", NOW, "best");
  assert.equal(best.wantedItems.length, 2);
  assert.equal(best.wantedItems.every((item) => item.quality === "best"), true);
});

test("movie Want is one wanted item and metadata keeps local art over provider art", () => {
  const title = mapScreenTitle("movie", {
    id: 603,
    title: "The Matrix",
    original_title: "The Matrix",
    release_date: "1999-03-31",
    overview: "A hacker learns the truth.",
    poster_path: "/matrix-poster.jpg",
    backdrop_path: "/matrix-backdrop.jpg",
    genres: [{ id: 28, name: "Action" }],
  });
  const card: DiscoverCard = cardFromScreenTitle(title);
  const want = planMovieWant(card, NOW);
  assert.equal(want.domainId, "movie.feature");
  assert.equal(want.subjectId, "tmdb:603");
  assert.equal(want.subjectName, "The Matrix (1999)");
  assert.equal(want.state, "wanted");
  assert.equal(want.quality, undefined);
  assert.equal(planMovieWant(card, NOW, "best").quality, "best");

  const existing: SubjectMetadataRecord = {
    catalogKey: card.catalogKey,
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:603",
    name: "Old Name",
    sortName: null,
    year: 1999,
    overview: null,
    provider: "tmdb",
    providerId: "603",
    poster: { kind: "local", path: "/local/poster.jpg" },
    backdrop: null,
    details: null,
    artwork: [],
    localNfoPath: "/library/movie.nfo",
    localArt: [{ kind: "local", path: "/local/poster.jpg" }],
    provenance: { name: "nfo" },
    state: "local",
    fetchedAt: NOW,
    updatedAt: NOW,
  };
  const record = discoverMetadataForTitle(card, title, NOW, existing);
  assert.equal(record.name, "The Matrix");
  assert.equal(record.poster?.kind, "local");
  assert.equal(record.poster?.path, "/local/poster.jpg");
  assert.equal(record.backdrop?.kind, "provider");
  assert.equal(record.localNfoPath, "/library/movie.nfo");
  assert.equal(record.provenance.name, "nfo");
  assert.equal(record.provenance.discover, "want");

  const fresh = discoverMetadataForTitle(card, title, NOW, null);
  assert.equal(fresh.poster?.kind, "provider");
  assert.equal(fresh.poster?.path, "/matrix-poster.jpg");
  assert.equal(fresh.state, "online");
});
