/**
 * Discover → New over HTTP against the real app and a fake TMDB transport.
 *
 * The shelves are TMDB lists; the tests prove the joins that make the page
 * useful: owned titles (including alias-matched ones) and dismissed titles are
 * hidden, Want persists a policy, metadata, alias and wanted item, the TV
 * default is the latest aired season with future tracking, and the all mode
 * and setting change add every aired season.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { IndexerError } from "@freebootarr/core";

import { callJson, deleteJson, patchJson, postJson, settingValue, startE2eApp, type E2eApp } from "./e2e-support.js";
import { createMetadataResolver, liveMetadataSource } from "../src/metadata-deps.js";
import { resetWantedStore } from "../src/wanted.js";

const NOW = "2026-12-04T12:00:00.000Z";

function movie(id: number, title: string, overrides: Record<string, unknown> = {}) {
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

function tv(id: number, name: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name,
    original_name: name,
    first_air_date: "2020-02-03",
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

function movieDetails(id: number, title: string) {
  return {
    ...movie(id, title),
    genres: [{ id: 28, name: "Action" }],
    ...(id === 603 ? {
      runtime: 136,
      tagline: "Welcome to the Real World.",
      status: "Released",
      homepage: "https://www.warnerbros.com/movies/matrix",
      production_companies: [{ id: 1, name: "Warner Bros." }],
      production_countries: [{ iso_3166_1: "US", name: "United States of America" }],
      release_dates: {
        results: [{ iso_3166_1: "US", release_dates: [{ certification: "R" }] }],
      },
      external_ids: { imdb_id: "tt0133093" },
      credits: {
        cast: [{ id: 2, name: "Keanu Reeves", character: "Neo", order: 0, profile_path: "/keanu.jpg" }],
        crew: [{ name: "Lana Wachowski", job: "Director" }],
      },
      images: {
        backdrops: [{ file_path: "/matrix-extra-backdrop.jpg" }],
        logos: [{ file_path: "/matrix-logo.png" }],
      },
      recommendations: {
        results: [movie(604, "Owned Film")],
      },
    } : {}),
  };
}

function tvDetails(id: number, name: string, seasons: readonly number[]) {
  return {
    ...tv(id, name),
    genres: [{ id: 18, name: "Drama" }],
    ...(id === 1399 ? {
      external_ids: { imdb_id: "tt0944947" },
      credits: {
        cast: [{ id: 1, name: "Emilia Clarke", character: "Daenerys Targaryen", order: 0, profile_path: "/emilia.jpg" }],
      },
    } : {}),
    seasons: seasons.map((season) => ({
      season_number: season,
      name: season === 0 ? "Specials" : `Season ${season}`,
      overview: null,
      air_date:
        season === 0
          ? "2010-01-01"
          : season === 1
            ? "2020-02-03"
            : season === 2
              ? "2022-02-03"
              : "2027-02-03",
      episode_count: 10,
      poster_path: null,
    })),
  };
}

interface FakeTmdb {
  readonly fetch: typeof fetch;
  readonly requests: URL[];
}

function fakeTmdb(): FakeTmdb {
  const requests: URL[] = [];
  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  const handler = (url: URL): Response => {
    const path = url.pathname;
    if (path === "/3/genre/movie/list") {
      return json({ genres: [{ id: 28, name: "Action" }, { id: 18, name: "Drama" }] });
    }
    if (path === "/3/genre/tv/list") {
      return json({ genres: [{ id: 18, name: "Drama" }] });
    }
    if (path === "/3/trending/movie/week") {
      const page = Number(url.searchParams.get("page") ?? "1");
      return json({
        page,
        total_pages: 3,
        results:
          page === 2
            ? [movie(608, "Second Page Film")]
            : [
                movie(603, "The Matrix"),
                movie(604, "Owned Film"),
                movie(605, "Wanted Film", { genre_ids: [18] }),
                movie(606, "Dismissed Film"),
                movie(99, "Alias Film"),
              ],
      });
    }
    if (path === "/3/movie/now_playing") {
      return json({ results: [movie(603, "The Matrix"), movie(604, "Owned Film")] });
    }
    if (path === "/3/movie/upcoming") {
      return json({
        page: 1,
        total_pages: 1,
        results: [movie(607, "Upcoming Film", { release_date: "2027-03-12" })],
      });
    }
    if (path === "/3/discover/movie") {
      const page = Number(url.searchParams.get("page") ?? "1");
      return json({
        page,
        total_pages: 2,
        results: [movie(605, "Wanted Film", { genre_ids: [18] })],
      });
    }
    if (path === "/3/movie/popular") {
      return json({ results: [movie(605, "Wanted Film", { genre_ids: [18] })] });
    }
    if (path === "/3/search/movie") {
      const page = Number(url.searchParams.get("page") ?? "1");
      return json({
        page,
        total_pages: 2,
        results:
          page === 2
            ? [movie(609, "Second Search Hit")]
            : [
                movie(603, "The Matrix"),
                movie(604, "Owned Film"),
                movie(99, "Alias Film"),
              ],
      });
    }
    if (path === "/3/movie/603") return json(movieDetails(603, "The Matrix"));
    if (path === "/3/movie/604") return json(movieDetails(604, "Owned Film"));
    if (path === "/3/movie/605") return json(movieDetails(605, "Wanted Film"));
    if (path === "/3/movie/606") return json(movieDetails(606, "Dismissed Film"));
    if (path === "/3/movie/99") return json(movieDetails(99, "Alias Film"));
    if (path === "/3/movie/607") {
      return json({ ...movieDetails(607, "Upcoming Film"), release_date: "2027-03-12" });
    }
    if (path === "/3/movie/608") return json(movieDetails(608, "Second Page Film"));
    if (path === "/3/movie/609") return json(movieDetails(609, "Second Search Hit"));

    if (path === "/3/trending/tv/week") {
      return json({
        results: [
          tv(1399, "Game of Thrones"),
          tv(1400, "Other Show"),
          tv(1401, "Owned Show"),
        ],
      });
    }
    if (path === "/3/tv/airing_today") {
      return json({ results: [tv(1400, "Other Show")] });
    }
    if (path === "/3/tv/on_the_air") {
      return json({ results: [tv(1401, "Owned Show")] });
    }
    if (path === "/3/discover/tv") {
      return json({ page: 1, total_pages: 1, results: [tv(1402, "New Series")] });
    }
    if (path === "/3/tv/popular") {
      return json({ results: [tv(1399, "Game of Thrones")] });
    }
    if (path === "/3/search/tv") {
      return json({ results: [tv(1399, "Game of Thrones"), tv(1401, "Owned Show")] });
    }
    if (path === "/3/tv/1399") return json(tvDetails(1399, "Game of Thrones", [0, 1, 2, 3]));
    if (path === "/3/tv/1400") return json(tvDetails(1400, "Other Show", [0, 1, 2]));
    if (path === "/3/tv/1401") return json(tvDetails(1401, "Owned Show", [1]));
    if (path === "/3/tv/1402") return json(tvDetails(1402, "New Series", [1]));
    return json({ status_message: "not found" }, 404);
  };

  const fetchImpl = (async (input: unknown): Promise<Response> => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : (input as { url: string }).url,
    );
    requests.push(url);
    return handler(url);
  }) as never;
  return { fetch: fetchImpl, requests };
}

async function startDiscoverApp(
  options: {
    readonly withTmdb?: boolean;
    readonly unavailable?: readonly { readonly providerId: string; readonly reason: string }[];
    readonly setupExtra?: (core: typeof import("@freebootarr/core")) => {
      readonly wanted?: unknown;
      readonly discover?: Record<string, unknown>;
    };
  } = {},
): Promise<E2eApp> {
  const withTmdb = options.withTmdb !== false;
  const tmdb = withTmdb ? fakeTmdb() : null;
  resetWantedStore();
  const app = await startE2eApp({
    setup: (core) => {
      const extra = options.setupExtra?.(core);
      return {
        metadata: tmdb === null
          ? { providers: new Map(), unavailable: options.unavailable ?? [] }
          : {
              providers: new Map([
                [
                  core.TMDB_PROVIDER_ID,
                  new core.TmdbProvider({
                    apiKey: "test-api-key-0123456789",
                    fetch: tmdb.fetch,
                    requestIntervalMs: 0,
                    now: () => Date.parse(NOW),
                  }),
                ],
              ]),
            },
        ...(extra?.wanted === undefined ? {} : { wanted: extra.wanted as never }),
        discover: { now: () => NOW, ...(extra?.discover ?? {}) },
      };
    },
  });
  return app;
}

function seedLibrary(app: E2eApp, input: {
  readonly mediaType: "movie" | "tv";
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly path: string;
}): void {
  app.core.db().prepare(
    `INSERT INTO library_entries
       (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
        subject_name, path, size_bytes, placed_how, quality_json, components_json,
        revision_json, updated_at_ms)
     VALUES (epoch_ms(?), NULL, NULL, 'adopted', ?, ?, ?, ?, ?, 1024, 'adopted', NULL, NULL, NULL, NULL)`,
  ).run(
    NOW,
    input.mediaType,
    input.subjectKind,
    input.subjectId,
    input.subjectName,
    input.path,
  );
}

function seedAliasSubject(app: E2eApp): void {
  app.core.writeSubjectMetadata({
    catalogKey: "movie:movie:tvdb:99",
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tvdb:99",
    name: "Alias Film",
    sortName: null,
    year: 2020,
    overview: null,
    provider: "tvdb",
    providerId: "99",
    poster: null,
    backdrop: null,
    details: null,
    artwork: [],
    localNfoPath: null,
    localArt: [],
    provenance: {},
    state: "local",
    fetchedAt: null,
    updatedAt: NOW,
  });
  app.core.writeSubjectAlias({
    catalogKey: "movie:movie:tvdb:99",
    provider: "tmdb",
    providerId: "99",
    kind: "movie",
  });
}

test("browse annotates shelves, filters genres and hides owned and alias-owned titles", async (t) => {
  const app = await startDiscoverApp();
  t.after(async () => {
    resetWantedStore();
    await app.close();
  });
  seedLibrary(app, {
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:604",
    subjectName: "Owned Film",
    path: "/library/Owned Film.mkv",
  });
  seedLibrary(app, {
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tvdb:99",
    subjectName: "Alias Film",
    path: "/library/Alias Film.mkv",
  });
  seedAliasSubject(app);
  seedLibrary(app, {
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "tmdb:1401:s1e1",
    subjectName: "Owned Show",
    path: "/library/Owned Show/S01E01.mkv",
  });

  const movies = await callJson(app, "/api/discover?media=movie");
  assert.equal(movies.status, 200);
  assert.equal(movies.body.media, "movie");
  assert.equal(movies.body.provider.available, true);
  assert.deepEqual(movies.body.genres, [
    { id: 28, name: "Action" },
    { id: 18, name: "Drama" },
  ]);
  assert.deepEqual(
    movies.body.shelves.map((shelf: { id: string }) => shelf.id),
    ["trending", "in-cinemas", "upcoming", "popular"],
  );
  const movieCards = movies.body.shelves.flatMap(
    (shelf: { cards: { providerId: string; state: string }[] }) => shelf.cards,
  );
  const movieIds = movieCards.map((card: { providerId: string }) => card.providerId);
  assert.ok(movieIds.includes("603"));
  assert.ok(movieIds.includes("605"));
  assert.ok(!movieIds.includes("604"), "owned movie is hidden");
  assert.ok(!movieIds.includes("99"), "alias-owned movie is hidden");
  assert.equal(movieCards.find((card: { providerId: string }) => card.providerId === "603").state, "new");

  const drama = await callJson(app, "/api/discover?media=movie&genre=18");
  assert.equal(drama.status, 200);
  const dramaIds = drama.body.shelves.flatMap(
    (shelf: { cards: { providerId: string }[] }) => shelf.cards.map((card) => card.providerId),
  );
  assert.deepEqual([...new Set(dramaIds)], ["605"]);

  const searched = await callJson(app, "/api/discover/search?media=movie&q=matrix");
  assert.equal(searched.status, 200);
  assert.deepEqual(
    searched.body.cards.map((card: { providerId: string }) => card.providerId),
    ["603"],
  );

  const shows = await callJson(app, "/api/discover?media=tv");
  assert.equal(shows.status, 200);
  assert.deepEqual(
    shows.body.shelves.map((shelf: { id: string }) => shelf.id),
    ["trending", "airing-today", "on-the-air", "new-series", "popular"],
  );
  const showIds = shows.body.shelves.flatMap(
    (shelf: { cards: { providerId: string }[] }) => shelf.cards.map((card) => card.providerId),
  );
  assert.ok(showIds.includes("1399"));
  assert.ok(showIds.includes("1402"));
  assert.ok(!showIds.includes("1401"), "owned show is hidden through its episode rows");

  assert.equal((await callJson(app, "/api/discover?media=music")).status, 400);
  assert.equal((await callJson(app, "/api/discover?media=movie&genre=abc")).status, 400);
  assert.equal((await callJson(app, "/api/discover/search?media=movie")).status, 400);
});

test("Want and Dismiss persist metadata, aliases, policy and wanted items", async (t) => {
  const app = await startDiscoverApp();
  t.after(async () => {
    resetWantedStore();
    await app.close();
  });
  seedLibrary(app, {
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:604",
    subjectName: "Owned Film",
    path: "/library/Owned Film.mkv",
  });
  seedLibrary(app, {
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tvdb:99",
    subjectName: "Alias Film",
    path: "/library/Alias Film.mkv",
  });
  seedAliasSubject(app);

  const wanted = await postJson(app, "/api/discover/want", {
    media: "movie",
    tmdbId: 603,
    quality: "best",
  });
  assert.equal(wanted.status, 200);
  assert.equal(wanted.body.catalogKey, "movie:movie:tmdb:603");
  assert.equal(wanted.body.tracking, "all");
  assert.equal(wanted.body.mode, null);
  assert.equal(wanted.body.created, 1);
  assert.equal(wanted.body.items.length, 1);
  assert.equal(wanted.body.items[0].domainId, "movie.feature");
  assert.equal(wanted.body.items[0].subjectId, "tmdb:603");
  assert.equal(wanted.body.items[0].subjectName, "The Matrix (2026)");
  assert.equal(wanted.body.items[0].quality, "best");
  assert.equal(wanted.body.policy.tracking, "all");
  assert.equal(app.core.selectSubjectMetadataByKey("movie:movie:tmdb:603")?.name, "The Matrix");
  assert.deepEqual(app.core.selectSubjectAliases("movie:movie:tmdb:603"), [
    { catalogKey: "movie:movie:tmdb:603", provider: "tmdb", providerId: "603", kind: "movie" },
  ]);

  const again = await postJson(app, "/api/discover/want", {
    media: "movie",
    tmdbId: "603",
  });
  assert.equal(again.status, 200);
  assert.equal(again.body.created, 0, "a second Want is idempotent");
  assert.equal(again.body.items.length, 1);

  const list = await callJson(app, "/api/wanted?domainId=movie.feature&mediaType=movie");
  assert.equal(list.body.items.length, 1);
  assert.equal(list.body.items[0].subjectId, "tmdb:603");

  const catalog = await callJson(app, "/api/library/catalog?mediaType=movie");
  const row = catalog.body.titles.find(
    (title: { catalogKey: string }) => title.catalogKey === "movie:movie:tmdb:603",
  );
  assert.ok(row, "the policy creates a wanted catalog title without a file");
  assert.equal(row.status, "wanted");
  assert.equal(row.tracking, "all");

  const browseAfterWant = await callJson(app, "/api/discover?media=movie");
  const shelfCard = browseAfterWant.body.shelves
    .flatMap((shelf: { cards: { providerId: string; state: string }[] }) => shelf.cards)
    .find((card: { providerId: string }) => card.providerId === "603");
  assert.equal(shelfCard.state, "wanted");

  const dismissed = await postJson(app, "/api/discover/dismiss", {
    media: "movie",
    tmdbId: 605,
  });
  assert.equal(dismissed.status, 200);
  assert.equal(dismissed.body.dismissed, true);
  assert.equal(dismissed.body.policy.tracking, "never");
  assert.equal(app.core.selectSubjectPolicy("movie:movie:tmdb:605")?.tracking, "never");
  assert.equal(app.core.selectSubjectMetadataByKey("movie:movie:tmdb:605")?.name, "Wanted Film");
  const browseAfterDismiss = await callJson(app, "/api/discover?media=movie");
  const visible = browseAfterDismiss.body.shelves.flatMap(
    (shelf: { cards: { providerId: string }[] }) => shelf.cards.map((card) => card.providerId),
  );
  assert.ok(!visible.includes("605"), "dismissed titles disappear from the shelves");
  assert.ok(visible.includes("603"), "wanted titles remain with a wanted badge");

  const ownedRefusal = await postJson(app, "/api/discover/want", {
    media: "movie",
    tmdbId: 604,
  });
  assert.equal(ownedRefusal.status, 409);
  assert.equal(ownedRefusal.body.error.details.code, "already-owned");
  const aliasRefusal = await postJson(app, "/api/discover/want", {
    media: "movie",
    tmdbId: 99,
  });
  assert.equal(aliasRefusal.status, 409);
  assert.equal(aliasRefusal.body.error.details.code, "already-owned");

  assert.equal((await postJson(app, "/api/discover/want", { media: "movie" })).status, 400);
  assert.equal(
    (await postJson(app, "/api/discover/want", { media: "movie", tmdbId: 0 })).status,
    400,
  );
  assert.equal(
    (await postJson(app, "/api/discover/want", { media: "movie", tmdbId: 603, mode: "all" }))
      .status,
    400,
  );
  assert.equal(
    (await postJson(app, "/api/discover/want", { media: "movie", tmdbId: 603, quality: "lossless" }))
      .status,
    400,
  );
});

test("TV Want defaults to the latest aired season, supports all, and follows the setting", async (t) => {
  const app = await startDiscoverApp();
  t.after(async () => {
    resetWantedStore();
    await app.close();
  });

  const latest = await postJson(app, "/api/discover/want", {
    media: "tv",
    tmdbId: 1399,
  });
  assert.equal(latest.status, 200);
  assert.equal(latest.body.catalogKey, "tv:series:tmdb:1399");
  assert.equal(latest.body.mode, "latest");
  assert.equal(latest.body.tracking, "future");
  assert.deepEqual(latest.body.seasons, [2]);
  assert.equal(latest.body.policy.tracking, "future");
  assert.equal(latest.body.items.length, 1);
  assert.equal(latest.body.items[0].domainId, "tv.episode");
  assert.equal(latest.body.items[0].subjectId, "tmdb:1399:s2");
  assert.equal(latest.body.items[0].subjectName, "Game of Thrones S2");

  const all = await postJson(app, "/api/discover/want", {
    media: "tv",
    tmdbId: 1399,
    mode: "all",
  });
  assert.equal(all.status, 200);
  assert.equal(all.body.mode, "all");
  assert.equal(all.body.tracking, "all");
  assert.deepEqual(all.body.seasons, [1, 2]);
  assert.equal(all.body.policy.tracking, "all");
  assert.equal(all.body.items.length, 2);
  assert.equal(all.body.created, 1, "the latest season pack already existed");

  const listed = await callJson(app, "/api/wanted?domainId=tv.episode&mediaType=tv");
  assert.deepEqual(
    listed.body.items.map((item: { subjectId: string }) => item.subjectId).sort(),
    ["tmdb:1399:s1", "tmdb:1399:s2"],
  );
  const presentation = await callJson(app,
    "/api/wanted?domainId=tv.episode&catalogKey=tv%3Aseries%3Atmdb%3A1399&presentation=discover");
  assert.deepEqual(
    presentation.body.items.map((item: { catalogKey: string; title: string; hasPoster: boolean }) =>
      [item.catalogKey, item.title, item.hasPoster]),
    [["tv:series:tmdb:1399", "Game of Thrones", true], ["tv:series:tmdb:1399", "Game of Thrones", true]],
  );
  const title = await callJson(app, `/api/discover/details?catalogKey=${encodeURIComponent(presentation.body.items[0].catalogKey)}`);
  assert.equal(title.status, 200);
  assert.equal(title.body.imdbId, "tt0944947");
  assert.deepEqual(title.body.cast, [{
    id: "1",
    name: "Emilia Clarke",
    character: "Daenerys Targaryen",
    order: 0,
    profilePath: "/emilia.jpg",
  }]);

  app.core.writeSettings([{ key: "discover.tv_want", value: "all" }], "test");
  const fromSetting = await postJson(app, "/api/discover/want", {
    media: "tv",
    tmdbId: 1400,
  });
  assert.equal(fromSetting.status, 200);
  assert.equal(fromSetting.body.mode, "all");
  assert.equal(fromSetting.body.tracking, "all");
  assert.deepEqual(fromSetting.body.seasons, [1, 2]);
});

test("music discovery retains eligible picks without adding them, and Wanted removes a pick from Browse", async (t) => {
  const releaseId = "ab123456-1234-1234-1234-123456789abc";
  let sourceCalls = 0;
  const app = await startE2eApp({
    setup: (core) => ({
      wanted: {
        store: new core.WantedStore(),
        registry: new core.WantedRegistry().register(core.createMusicDomain({
          sources: [{
            id: "fixture",
            label: "Fixture",
            async fetch() {
              sourceCalls += 1;
              return [
                { releaseId, title: "Eligible Record", artist: "Example", genres: ["power metal"], released: new Date().toISOString() },
                { releaseId: "undated-release", title: "Undated Record", artist: "Example" },
              ];
            },
          }],
        })),
      },
    }),
  });
  t.after(() => app.close());
  app.core.writeSettings([{ key: "preferred_genres", value: { metal: 6 } }], "test");

  assert.deepEqual((await callJson(app, "/api/discover/music")).body, {
    runId: null, generatedAt: null, tasteChanged: null, cards: [],
  });
  assert.equal(sourceCalls, 0);

  const run = await postJson(app, "/api/wanted/run", {
    domainId: "music.release", promote: false, floor: 0,
  });
  assert.equal(run.status, 200);
  assert.equal(run.body.report.promoted, 0);
  const feed = await callJson(app, "/api/discover/music");
  assert.equal(feed.body.runId, run.body.report.runId);
  assert.equal(feed.body.tasteChanged, false);
  assert.deepEqual(feed.body.cards.map((card: { subjectId: string; coverId: string }) =>
    [card.subjectId, card.coverId]), [[releaseId, releaseId]]);
  assert.match(feed.body.cards[0].explanation, /Matched your taste for power metal/);
  app.core.saveTasteArtist({ role: "seed", mbid: releaseId }, "test");
  assert.equal((await callJson(app, "/api/discover/music")).body.tasteChanged, false, "saved artists do not influence discovery");
  app.core.writeSettings([{ key: "preferred_genres", value: { metal: 7 } }], "test");
  const stale = (await callJson(app, "/api/discover/music")).body;
  assert.equal(stale.tasteChanged, true);
  assert.deepEqual(stale.cards, feed.body.cards, "a preference change does not rewrite recorded reasons or picks");
  assert.equal((await callJson(app, "/api/wanted?domainId=music.release")).body.items.length, 0);

  const saved = await postJson(app, "/api/wanted", {
    domainId: "music.release", subjectId: releaseId, subjectName: "Example — Eligible Record",
  });
  assert.equal(saved.status, 201);
  assert.deepEqual((await callJson(app, "/api/discover/music")).body.cards, []);
  assert.equal((await callJson(app, "/api/wanted?domainId=music.release")).body.items[0].subjectId, releaseId);
  assert.equal(sourceCalls, 1, "browsing never reruns discovery");

  assert.equal((await deleteJson(app, `/api/wanted/${saved.body.item.id}`)).status, 200);
  const promoted = await postJson(app, "/api/wanted/run", {
    domainId: "music.release", promote: true, floor: 0,
  });
  assert.equal(promoted.body.report.promoted, 1);
  const item = (await callJson(app, "/api/wanted?domainId=music.release")).body.items[0];
  const promotedDecisions = (await callJson(
    app,
    `/api/decisions?${new URLSearchParams({
      runId: promoted.body.report.runId,
      mediaType: "music",
      subjectId: releaseId,
      outcome: "published",
      limit: "1",
    }).toString()}`,
  )).body.decisions;
  assert.equal(item.reason, promotedDecisions[0]?.reason, "the wanted row carries the run's own explanation");
  assert.match(item.reason, /Matched your taste for power metal \(metal 7×\)\./);
  assert.equal(item.runId, promoted.body.report.runId);
  assert.equal(item.state, "wanted", "promotion did not start a download");
});

test("title details use a live operator OMDb key, keep ratings separate and survive an upstream refusal", async (t) => {
  const titlePath = "/api/discover/details?catalogKey=movie%3Amovie%3Atmdb%3A603";
  const tmdb = fakeTmdb();
  const keys: (string | null)[] = [];
  const app = await startE2eApp({
    setup: (core) => ({
      metadata: liveMetadataSource(createMetadataResolver({
        env: {},
        readLookups: () => ({
          tmdbApiKey: "fixture-tmdb", acoustidApiKey: "", tmdbRequestIntervalMs: 0,
          omdbApiKey: core.effectiveSettings().lookups.omdb_api_key,
        }),
        async fetch(input) {
          const url = new URL(input instanceof Request ? input.url : input);
          if (url.hostname !== "www.omdbapi.com") return tmdb.fetch(input);
          assert.equal(url.searchParams.get("i"), "tt0133093");
          const key = url.searchParams.get("apikey");
          keys.push(key);
          return Response.json(key === "operator-omdb"
            ? {
                Response: "True", imdbID: "tt0133093", imdbRating: "8.7", Metascore: "N/A",
                Ratings: [
                  { Source: "Rotten Tomatoes", Value: "83%" },
                  { Source: "Metacritic", Value: "73/100" },
                  { Source: "Other", Value: "100%" },
                ],
              }
            : { Response: "False", Error: `Invalid API key: ${key}` });
        },
      })),
    }),
  });
  t.after(() => app.close());
  const publicDetails = await callJson(app, titlePath);
  assert.equal(publicDetails.status, 200);
  assert.deepEqual(publicDetails.body.cast, [{
    id: "2",
    name: "Keanu Reeves",
    character: "Neo",
    order: 0,
    profilePath: "/keanu.jpg",
  }]);
  assert.deepEqual(publicDetails.body.genres, ["Action"]);
  assert.equal(publicDetails.body.imdbId, "tt0133093");
  assert.equal(publicDetails.body.tagline, "Welcome to the Real World.");
  assert.equal(publicDetails.body.certification, "R");
  assert.equal(publicDetails.body.status, "Released");
  assert.equal(publicDetails.body.homepage, "https://www.warnerbros.com/movies/matrix");
  assert.deepEqual(publicDetails.body.directors, ["Lana Wachowski"]);
  assert.deepEqual(publicDetails.body.studios, ["Warner Bros."]);
  assert.deepEqual(publicDetails.body.countries, ["United States of America"]);
  assert.equal(publicDetails.body.backdropPath, "/603-backdrop.jpg");
  assert.deepEqual(publicDetails.body.backdrops, ["/603-backdrop.jpg", "/matrix-extra-backdrop.jpg"]);
  assert.equal(publicDetails.body.logoPath, "/matrix-logo.png");
  assert.deepEqual(publicDetails.body.logos, ["/matrix-logo.png"]);
  assert.deepEqual(
    (publicDetails.body.recommendations as Array<{ catalogKey: string; title: string }>)
      .map((entry) => [entry.catalogKey, entry.title]),
    [["movie:movie:tmdb:604", "Owned Film"]],
  );
  assert.deepEqual(publicDetails.body.ratings, [{ source: "TMDB", value: 7.5, scale: 10 }]);
  assert.deepEqual(keys, []);
  assert.ok(tmdb.requests.some((url) =>
    url.searchParams.get("append_to_response") === "credits,external_ids,images,recommendations"));
  assert.equal((await callJson(app, "/api/discover/details?catalogKey=music:release:id")).status, 400);

  const saveKey = async (value: string) => {
    const saved = await patchJson(app, "/api/settings", { updates: [{ key: "lookups.omdb_api_key", value }] });
    assert.equal(saved.status, 200);
    const settings = await callJson(app, "/api/settings");
    assert.equal(settingValue(settings.body, "lookups.omdb_api_key"), value === "" ? "" : null);
    if (value !== "") assert.ok(!JSON.stringify(settings.body).includes(value));
  };
  await saveKey("operator-omdb");
  const rated = await callJson(app, titlePath);
  assert.equal(rated.status, 200);
  assert.deepEqual(rated.body.ratings, [
    { source: "TMDB", value: 7.5, scale: 10 },
    { source: "IMDb", value: 8.7, scale: 10 },
    { source: "Rotten Tomatoes", value: 83, scale: 100 },
    { source: "Metacritic", value: 73, scale: 100 },
  ]);
  assert.equal(rated.body.ratingsWarning, null);
  await callJson(app, titlePath);
  assert.deepEqual(keys, ["operator-omdb"], "reopening the same title uses the provider cache");

  await saveKey("rejected-omdb");
  const fallback = await callJson(app, titlePath);
  assert.equal(fallback.status, 200);
  assert.deepEqual(fallback.body.ratings, publicDetails.body.ratings);
  assert.equal(fallback.body.ratingsWarning, "OMDb rejected the configured key");
  assert.ok(!JSON.stringify(fallback.body).includes("rejected-omdb"));
  await saveKey("");
  assert.deepEqual((await callJson(app, titlePath)).body, publicDetails.body);
  assert.deepEqual(keys, ["operator-omdb", "rejected-omdb"]);
});

test("missing TMDB and disabled media explain themselves on reads and refuse writes", async (t) => {
  const app = await startDiscoverApp({
    withTmdb: false,
    unavailable: [{ providerId: "tmdb", reason: "no TMDB key is configured" }],
  });
  t.after(async () => {
    resetWantedStore();
    await app.close();
  });

  const browse = await callJson(app, "/api/discover?media=movie");
  assert.equal(browse.status, 200);
  assert.equal(browse.body.provider.available, false);
  assert.equal(browse.body.provider.reason, "no TMDB key is configured");
  assert.deepEqual(browse.body.shelves, []);
  assert.deepEqual(browse.body.genres, []);

  const search = await callJson(app, "/api/discover/search?media=movie&q=matrix");
  assert.equal(search.status, 200);
  assert.equal(search.body.provider.available, false);
  assert.deepEqual(search.body.cards, []);

  const want = await postJson(app, "/api/discover/want", { media: "movie", tmdbId: 603 });
  assert.equal(want.status, 503);
  assert.match(want.body.error.message, /no TMDB key is configured/);

  const dismiss = await postJson(app, "/api/discover/dismiss", { media: "movie", tmdbId: 603 });
  assert.equal(dismiss.status, 503);

  app.core.writeSettings([{ key: "media.movie.enabled", value: false }], "test");
  const disabledBrowse = await callJson(app, "/api/discover?media=movie");
  assert.equal(disabledBrowse.status, 200);
  assert.equal(disabledBrowse.body.provider.available, false);
  assert.match(disabledBrowse.body.provider.reason, /media\.movie\.enabled/);
  const disabledWant = await postJson(app, "/api/discover/want", { media: "movie", tmdbId: 603 });
  assert.equal(disabledWant.status, 403);
  assert.equal(disabledWant.body.error.details.code, "media-disabled");
  const disabledDismiss = await postJson(app, "/api/discover/dismiss", {
    media: "movie",
    tmdbId: 603,
  });
  assert.equal(disabledDismiss.status, 403);
});

test("shelf paging, genre discover browsing and search paging expose pager facts", async (t) => {
  const app = await startDiscoverApp();
  t.after(async () => {
    resetWantedStore();
    await app.close();
  });

  const page1 = await callJson(app, "/api/discover/shelf?media=movie&shelf=trending&page=1");
  assert.equal(page1.status, 200, JSON.stringify(page1.body));
  assert.equal(page1.body.shelfId, "trending");
  assert.equal(page1.body.label, "Trending movies");
  assert.match(page1.body.description, /TMDB worldwide this week/);
  assert.equal(page1.body.page, 1);
  assert.equal(page1.body.totalPages, 3);
  assert.equal(page1.body.hasMore, true);
  assert.ok(page1.body.cards.some((card: { providerId: string }) => card.providerId === "603"));

  const page2 = await callJson(app, "/api/discover/shelf?media=movie&shelf=trending&page=2");
  assert.equal(page2.status, 200);
  assert.equal(page2.body.page, 2);
  assert.equal(page2.body.hasMore, true);
  assert.deepEqual(page2.body.cards.map((card: { providerId: string }) => card.providerId), ["608"]);

  const genre = await callJson(app, "/api/discover/shelf?media=movie&shelf=trending&genre=18&page=1");
  assert.equal(genre.status, 200, JSON.stringify(genre.body));
  assert.equal(genre.body.selectedGenre, 18);
  assert.equal(genre.body.totalPages, 2);
  assert.deepEqual(genre.body.cards.map((card: { providerId: string }) => card.providerId), ["605"]);

  const search2 = await callJson(app, "/api/discover/search?media=movie&q=matrix&page=2");
  assert.equal(search2.status, 200, JSON.stringify(search2.body));
  assert.equal(search2.body.page, 2);
  assert.equal(search2.body.totalPages, 2);
  assert.equal(search2.body.hasMore, false);
  assert.deepEqual(search2.body.cards.map((card: { providerId: string }) => card.providerId), ["609"]);

  assert.equal((await callJson(app, "/api/discover/shelf?media=movie&shelf=nope")).status, 400);
  assert.equal((await callJson(app, "/api/discover/shelf?media=movie&shelf=trending&page=0")).status, 400);
  assert.equal((await callJson(app, "/api/discover/shelf?media=movie&shelf=trending&page=501")).status, 400);
  assert.equal((await callJson(app, "/api/discover/search?media=movie&q=matrix&page=0")).status, 400);
});

test("availability is manual and read-only; fetch adds to Wanted and grabs with an override", async (t) => {
  const NOW_LOCAL = "2026-12-04T12:00:00.000Z";
  const magnet = (character: string): string => `magnet:?xt=urn:btih:${character.repeat(40)}`;
  const release = (guid: string, title: string, character: string) => ({
    id: `rel-${guid}`,
    title,
    sizeBytes: 4_000_000_000,
    publishedAt: NOW_LOCAL,
    categories: [111],
    indexerCategories: [],
    downloadUrl: magnet(character),
    infoUrl: null,
    guid,
    protocol: "torrent",
    seeders: 12,
    peers: 20,
    magnetUri: magnet(character),
    infoHash: character.repeat(40),
  });
  const approvedRelease = release(
    "guid-approved",
    "The.Matrix.2026.1080p.BluRay.x264-GRP",
    "a",
  );
  const weakRelease = release("guid-weak", "The.Matrix.2026.GRP", "b");
  let activeReleases: Record<string, unknown>[] = [];
  let searchCalls = 0;
  let wantedStore: import("@freebootarr/core").WantedStore | undefined;

  const app = await startDiscoverApp({
    setupExtra: (core) => {
      const client = new core.MemoryClient({ id: "memory-discover", protocol: "torrent" });
      const grabStore = new core.SqlGrabStore();
      wantedStore = new core.WantedStore({
        directory: `${core.stateDir()}/wanted-discover-availability`,
      });
      const registry = new core.WantedRegistry()
        .register(core.createMovieDomain())
        .register(core.createTvDomain())
        .register(core.createMusicDiscoveryDomain());
      const indexer = {
        id: "site-1",
        name: "Site One",
        protocol: "torrent",
        privacy: "private",
        async capabilities() {
          return { modes: ["text", "movie"], categories: [111, 211], limits: {} } as never;
        },
        async search() {
          searchCalls += 1;
          return activeReleases as never;
        },
        async resolve() {
          throw new IndexerError("unsupported", "the client fetches the link itself");
        },
        async test() {},
      } as unknown as import("@freebootarr/core").Indexer;
      const acquisition = {
        store: grabStore,
        service: undefined as never,
        clients: [client],
        indexers: [indexer],
      };
      return {
        wanted: { registry, store: wantedStore, actor: "test", now: () => NOW_LOCAL, acquisition },
        discover: { acquisition },
      };
    },
  });
  t.after(async () => {
    resetWantedStore();
    await app.close();
  });

  await callJson(app, "/api/discover?media=movie");
  await callJson(app, "/api/discover/shelf?media=movie&shelf=trending&page=1");
  assert.equal(searchCalls, 0, "browsing Discover never searches sites");

  activeReleases = [approvedRelease];
  const available = await postJson(app, "/api/discover/availability", {
    media: "movie",
    tmdbId: 603,
  });
  assert.equal(available.status, 200, JSON.stringify(available.body));
  assert.equal(available.body.outcome, "available");
  assert.equal(available.body.released, true);
  assert.equal(available.body.items.length, 1);
  assert.equal(available.body.items[0].approved, 1);
  assert.equal(available.body.items[0].candidates[0].outcome, "approved");
  assert.ok(searchCalls > 0, "the manual check searched the sites");
  assert.equal(
    (await callJson(app, "/api/wanted?domainId=movie.feature")).body.items.length,
    0,
    "checking availability creates no wanted item",
  );

  activeReleases = [weakRelease];
  const below = await postJson(app, "/api/discover/availability", {
    media: "movie",
    tmdbId: 603,
  });
  assert.equal(below.status, 200, JSON.stringify(below.body));
  assert.equal(below.body.outcome, "below-quality");
  assert.equal(below.body.items[0].approved, 0);
  assert.equal(below.body.items[0].candidates[0].outcome, "rejected");
  assert.ok(below.body.items[0].candidates[0].reason);

  const candidate = {
    indexerId: "site-1",
    guid: "guid-weak",
    title: weakRelease.title,
  };
  const preview = await postJson(app, "/api/discover/fetch", {
    media: "movie",
    tmdbId: 603,
    candidate,
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.dryRun, true);
  assert.equal(preview.body.preview.overrideRequired, true);
  assert.equal(preview.body.grab, null);
  assert.equal(
    (await callJson(app, "/api/wanted?domainId=movie.feature")).body.items.length,
    0,
    "a dry-run fetch writes nothing",
  );

  const unconfirmed = await postJson(app, "/api/discover/fetch", {
    media: "movie",
    tmdbId: 603,
    candidate,
    override: true,
    dryRun: false,
  });
  assert.equal(unconfirmed.status, 400, JSON.stringify(unconfirmed.body));
  assert.equal(unconfirmed.body.error.details.code, "confirm-required");

  const refused = await postJson(app, "/api/discover/fetch", {
    media: "movie",
    tmdbId: 603,
    candidate,
    override: false,
    dryRun: false,
    confirm: true,
  });
  assert.equal(refused.status, 422, JSON.stringify(refused.body));
  assert.equal(refused.body.error.details.code, "candidate-rejected");

  const fetched = await postJson(app, "/api/discover/fetch", {
    media: "movie",
    tmdbId: 603,
    candidate,
    override: true,
    dryRun: false,
    confirm: true,
  });
  assert.equal(fetched.status, 201, JSON.stringify(fetched.body));
  assert.equal(fetched.body.overrideUsed, true);
  assert.equal(typeof fetched.body.decisionId, "number");
  assert.ok(fetched.body.grab);
  assert.equal(fetched.body.catalogKey, "movie:movie:tmdb:603");
  const listed = await callJson(app, "/api/wanted?domainId=movie.feature");
  assert.equal(listed.body.items.length, 1);
  assert.equal(listed.body.items[0].subjectId, "tmdb:603");
  assert.equal(listed.body.items[0].state, "grabbed");
  assert.equal(wantedStore?.get(fetched.body.wantedId)?.releaseDate, "2026-01-02");

  const beforeUnreleased = searchCalls;
  const unreleased = await postJson(app, "/api/discover/availability", {
    media: "movie",
    tmdbId: 607,
  });
  assert.equal(unreleased.status, 200, JSON.stringify(unreleased.body));
  assert.equal(unreleased.body.outcome, "not-released");
  assert.equal(unreleased.body.released, false);
  assert.equal(unreleased.body.releaseDate, "2027-03-12");
  assert.equal(searchCalls, beforeUnreleased, "an unreleased title does not search sites");
  assert.equal(unreleased.body.items.length, 0);

  const anyway = await postJson(app, "/api/discover/availability", {
    media: "movie",
    tmdbId: 607,
    searchAnyway: true,
  });
  assert.equal(anyway.status, 200, JSON.stringify(anyway.body));
  assert.notEqual(anyway.body.outcome, "not-released");
  assert.ok(searchCalls > beforeUnreleased, "Search sites anyway runs the search");

  activeReleases = [];
  const tvAll = await postJson(app, "/api/discover/availability", {
    media: "tv",
    tmdbId: 1399,
    mode: "all",
  });
  assert.equal(tvAll.status, 200, JSON.stringify(tvAll.body));
  assert.deepEqual(
    tvAll.body.items.map((item: { season: number | null }) => item.season),
    [1, 2],
  );
  assert.equal(tvAll.body.outcome, "none");
  const tvLatest = await postJson(app, "/api/discover/availability", {
    media: "tv",
    tmdbId: 1399,
  });
  assert.equal(tvLatest.status, 200, JSON.stringify(tvLatest.body));
  assert.deepEqual(
    tvLatest.body.items.map((item: { season: number | null }) => item.season),
    [2],
  );
});
