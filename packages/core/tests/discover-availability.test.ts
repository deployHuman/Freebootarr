import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-discover-availability-"));
process.env.OVERTURE_STATE_DIR = stateDir;
process.env.FREEBOOTARR_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("../src/index.js");
let core: Core;

function release(index: number, title: string, overrides: Record<string, unknown> = {}) {
  const hash = `${index}`.repeat(40).slice(0, 40);
  return {
    id: `rel-${index}`,
    title,
    sizeBytes: 4_000_000_000,
    publishedAt: "2026-01-01T00:00:00.000Z",
    categories: [111],
    indexerCategories: [],
    downloadUrl: `magnet:?xt=urn:btih:${hash}`,
    infoUrl: null,
    guid: `guid-${index}`,
    protocol: "torrent" as const,
    seeders: 20,
    peers: 30,
    magnetUri: `magnet:?xt=urn:btih:${hash}`,
    infoHash: hash,
    ...overrides,
  };
}

function candidate(index: number, title: string, overrides: Record<string, unknown> = {}) {
  const originRelease = release(index, title, overrides);
  return {
    id: `indexer-1:guid-${index}`,
    key: { tier: "guid" as const, value: `indexer-1:guid-${index}` },
    release: originRelease,
    origin: { indexerId: "indexer-1", release: originRelease },
    sources: [
      {
        indexerId: "indexer-1",
        indexerName: "Test Indexer",
        guid: originRelease.guid,
        seeders: originRelease.seeders,
        sizeBytes: originRelease.sizeBytes,
        publishedAt: originRelease.publishedAt,
      },
    ],
    indexerCount: 1,
  };
}

function movieCard() {
  const card = core.mapDiscoverCard(
    "movie",
    {
      id: 603,
      title: "The Matrix",
      original_title: "The Matrix",
      release_date: "2026-01-02",
      overview: "A hacker learns the truth.",
      poster_path: null,
      backdrop_path: null,
      genre_ids: [28],
      popularity: 10,
      vote_average: 7.5,
      vote_count: 100,
      original_language: "en",
      adult: false,
    },
    "card",
  );
  assert.ok(card);
  return card;
}

const NOW = "2026-12-19T18:00:00.000Z";

before(async () => {
  core = await import("../src/index.js");
  core.migrate();
});

after(() => {
  core?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

test("manual availability classifies matching, rejected and missing releases without writing anything", async () => {
  const card = movieCard();
  const settings = core.effectiveSettings();
  const input = core.planMovieWant(card, NOW);
  const run = async (candidates: unknown[], outcomes?: unknown[]) =>
    core.checkDiscoverAvailability({
      items: [{ season: null, input }],
      settings,
      now: NOW,
      runId: "availability-test",
      search: async () =>
        ({
          candidates,
          ...(outcomes === undefined ? {} : { outcomes }),
        }) as never,
    });

  const available = await run([candidate(1, "The.Matrix.2026.1080p.BluRay.x264-GRP")]);
  assert.equal(available.outcome, "available");
  assert.equal(available.items[0]?.approved, 1);
  assert.equal(available.items[0]?.subjectName, "The Matrix (2026)");
  assert.equal(available.items[0]?.candidates[0]?.outcome, "approved");

  const below = await run([candidate(2, "The.Matrix.2026.GRP")]);
  assert.equal(below.outcome, "below-quality");
  assert.equal(below.items[0]?.approved, 0);
  assert.equal(below.items[0]?.rejected, 1);
  assert.ok(below.items[0]?.candidates[0]?.gate);

  const none = await run([], [
    { indexerId: "indexer-1", status: "ok" },
    { indexerId: "indexer-2", status: "failed", error: "down" },
  ]);
  assert.equal(none.outcome, "none");
  assert.equal(none.items[0]?.note, "1 of 2 sites answered");
});

test("TV availability checks each season in the selector's plan", async () => {
  const card = core.mapDiscoverCard(
    "tv",
    {
      id: 1399,
      name: "Game of Thrones",
      original_name: "Game of Thrones",
      first_air_date: "2020-02-03",
      overview: "Noble houses.",
      poster_path: null,
      backdrop_path: null,
      genre_ids: [18],
      popularity: 10,
      vote_average: 8,
      vote_count: 100,
      original_language: "en",
      adult: false,
    },
    "card",
  );
  assert.ok(card);
  const seasons = [
    { seriesId: "1399", seasonNumber: 1, name: "Season 1", overview: null, airDate: "2020-02-03", episodeCount: 10, poster: null },
    { seriesId: "1399", seasonNumber: 2, name: "Season 2", overview: null, airDate: "2022-02-03", episodeCount: 10, poster: null },
    { seriesId: "1399", seasonNumber: 3, name: "Season 3", overview: null, airDate: "2027-02-03", episodeCount: 10, poster: null },
  ];
  const plan = core.planTvWant(card, seasons, "all", NOW);
  assert.deepEqual(plan.seasonNumbers, [1, 2]);
  const result = await core.checkDiscoverAvailability({
    items: plan.wantedItems.map((input, index) => ({ season: plan.seasonNumbers[index] ?? null, input })),
    settings: core.effectiveSettings(),
    now: NOW,
    runId: "tv-availability",
    search: async () => ({
    candidates: [candidate(3, "Game.of.Thrones.S01.1080p.BluRay.x264-GRP", { categories: [211] })],
  }),
  });
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0]?.season, 1);
  assert.equal(result.items[1]?.season, 2);
  assert.equal(result.items[0]?.outcome, "available");
  assert.equal(result.items[1]?.outcome, "below-quality");
  assert.equal(result.items[1]?.approved, 0);
  assert.equal(result.outcome, "available");
});

test("a localized display title falls back to the original title for the site search", async () => {
  const card = core.mapDiscoverCard(
    "movie",
    {
      id: 9595,
      title: "Hot Shots! Höjdarna!",
      original_title: "Hot Shots!",
      release_date: "1991-07-31",
      overview: "A parody.",
      poster_path: null,
      backdrop_path: null,
      genre_ids: [28, 35],
      popularity: 10,
      vote_average: 6.7,
      vote_count: 100,
      original_language: "en",
      adult: false,
    },
    "card",
  );
  assert.ok(card);
  const input = core.planMovieWant(card, NOW);
  assert.equal(input.subjectName, "Hot Shots! Höjdarna! (1991)");
  assert.equal(input.originalTitle, "Hot Shots!");

  const queries: string[] = [];
  const result = await core.checkDiscoverAvailability({
    items: [{ season: null, input }],
    settings: core.effectiveSettings(),
    now: NOW,
    runId: "localized-title",
    search: async (request) => {
      queries.push(request.query ?? "");
      return request.query === "Hot Shots!"
        ? { candidates: [candidate(11, "Hot.Shots.1991.1080p.BluRay.x264-GRP")] }
        : { candidates: [] };
    },
  });
  assert.deepEqual(queries, ["Hot Shots! Höjdarna!", "Hot Shots!"]);
  assert.equal(result.outcome, "available");
  assert.equal(result.items[0]?.approved, 1);
});

test("a localized TV title falls back to the original title for the site search", async () => {
  const card = core.mapDiscoverCard(
    "tv",
    {
      id: 4242,
      name: "Den Lokaliserade Serien",
      original_name: "The Localized Show",
      first_air_date: "2020-02-03",
      overview: "A show.",
      poster_path: null,
      backdrop_path: null,
      genre_ids: [18],
      popularity: 10,
      vote_average: 8,
      vote_count: 100,
      original_language: "en",
      adult: false,
    },
    "card",
  );
  assert.ok(card);
  const seasons = [
    { seriesId: "4242", seasonNumber: 1, name: "Season 1", overview: null, airDate: "2020-02-03", episodeCount: 10, poster: null },
  ];
  const plan = core.planTvWant(card, seasons, "latest", NOW);
  assert.equal(plan.wantedItems[0]?.originalTitle, "The Localized Show");

  const queries: string[] = [];
  const result = await core.checkDiscoverAvailability({
    items: plan.wantedItems.map((input, index) => ({ season: plan.seasonNumbers[index] ?? null, input })),
    settings: core.effectiveSettings(),
    now: NOW,
    runId: "localized-tv-title",
    search: async (request) => {
      queries.push(request.query ?? "");
      return request.query?.startsWith("The Localized Show") === true
        ? { candidates: [candidate(12, "The.Localized.Show.S01.1080p.BluRay.x264-GRP", { categories: [211] })] }
        : { candidates: [] };
    },
  });
  assert.deepEqual(queries, [
    "Den Lokaliserade Serien",
    "Den Lokaliserade Serien S1",
    "The Localized Show",
  ]);
  assert.equal(result.outcome, "available");
  assert.equal(result.items[0]?.approved, 1);
});

test("an unreleased wanted movie shows not released and is paused only for the scheduled pass", async () => {
  assert.equal(core.wantedReleaseIsFuture("2027-03-12", NOW), true);
  assert.equal(core.wantedReleaseIsFuture("2026-12-19", NOW), false);
  assert.equal(core.wantedReleaseIsFuture("2027-02", NOW), true);
  assert.equal(core.wantedReleaseLabel("2027-03-12"), "12 Mar 2027");

  const store = new core.WantedStore({ directory: path.join(stateDir, "wanted-release") });
  const added = store.add(core.planMovieWant(movieCard(), NOW), "test");
  // Re-add with a future release date through the same input shape.
  const upcoming = store.add(
    { ...core.planMovieWant(movieCard(), NOW), subjectId: "tmdb:700", subjectName: "Future Film (2026)", releaseDate: "2027-03-12" },
    "test",
  );
  assert.equal(added.item.releaseDate, "2026-01-02");
  assert.equal(upcoming.item.releaseDate, "2027-03-12");

  const status = core.wantedAcquireStatusOf({
    item: upcoming.item,
    attempt: null,
    decisions: [],
    grab: null,
    now: NOW,
    retryAfterHours: 6,
    mediaEnabled: true,
    acquireEnabled: true,
  });
  assert.equal(status.phase, "not-released");
  assert.match(status.summary, /12 Mar 2027/);

  const calls: string[] = [];
  const search = async () => {
    calls.push("search");
    return { candidates: [] };
  };
  const scheduled = await core.runWantedAcquire({
    store,
    settings: core.effectiveSettings(),
    now: NOW,
    search,
  });
  assert.deepEqual(
    scheduled.items.map((item) => item.wantedId),
    [added.item.id],
    "the scheduled pass skips the unreleased item and still visits the released one",
  );
  assert.equal(calls.length, 1);
  const explicit = await core.runWantedAcquire({
    store,
    settings: core.effectiveSettings(),
    now: NOW,
    wantedIds: [upcoming.item.id],
    search,
  });
  assert.equal(explicit.items.length, 1, "an explicit single-item search still runs");
  assert.equal(calls.length, 2);
});
