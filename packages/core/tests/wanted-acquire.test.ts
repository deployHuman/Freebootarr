import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-wanted-acquire-"));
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
    sizeBytes: 300_000_000,
    publishedAt: "2026-01-01T00:00:00.000Z",
    categories: [300, 311],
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

function settingsWith(auto: Record<string, number> = {}): import("../src/index.js").Settings {
  const base = core.effectiveSettings();
  return {
    ...base,
    acquisition: {
      ...base.acquisition,
      auto: { ...base.acquisition.auto, ...auto },
    },
  };
}

before(async () => {
  core = await import("../src/index.js");
  core.migrate();
});

after(() => {
  core?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

test("music query parsing and release matching use folded artist and title tokens", () => {
  assert.deepEqual(core.musicSearchQueryOf("The Band — Blue Album"), {
    artist: "The Band",
    title: "Blue Album",
    query: "The Band Blue Album",
  });
  assert.equal(core.musicSearchQueryOf(""), null);
  assert.equal(core.musicReleaseMatches({ artist: "The Band", title: "Blue Album" }, "The.Band.-.Blue.Album.FLAC"), true);
  assert.equal(core.musicReleaseMatches({ artist: "The Band", title: "Blue Album" }, "Other Band - Red Album FLAC"), false);
  assert.deepEqual(core.extractMusicQuality({ title: "Album [24bit FLAC]", categories: [300] }), {
    lossless: true,
    bitDepth: 24,
  });
  assert.deepEqual(core.extractMusicQuality({ title: "Album MP3 320kbps", categories: [300] }), {
    bitrateKbps: 320,
  });
  assert.deepEqual(core.extractMusicQuality({ title: "Album", categories: [300] }), {});
});

test("a dry run previews a candidate without decisions, attempts or state change", async () => {
  const store = new core.WantedStore({
    directory: path.join(stateDir, "wanted-dry"),
  });
  const added = store.add({
    domainId: "music.release",
    mediaType: "music",
    subjectKind: "release",
    subjectId: "deezer:1",
    subjectName: "The Band — Blue Album",
    state: "wanted",
    reason: null,
    runId: null,
  }, "test");
  let grabbed = 0;
  const report = await core.runWantedAcquire({
    store,
    settings: settingsWith(),
    now: "2026-01-01T00:00:00.000Z",
    dryRun: true,
    search: async () => ({ candidates: [candidate(1, "The Band - Blue Album [FLAC]")] }),
    grab: async () => {
      grabbed += 1;
      return { grabId: "grab-1", state: "sent", clientId: "client-1" };
    },
  });
  assert.equal(report.totals.previewed, 1);
  assert.equal(report.totals.grabbed, 0);
  assert.equal(grabbed, 0);
  assert.equal(report.items[0]?.selected?.title, "The Band - Blue Album [FLAC]");
  assert.equal(store.get(added.item.id)?.state, "wanted");
  assert.equal(core.selectWantedAcquireAttempts({ wantedId: added.item.id }).length, 0);
});

test("an approved candidate records decisions, sends the grab and moves wanted to grabbed", async () => {
  const store = new core.WantedStore({
    directory: path.join(stateDir, "wanted-apply"),
  });
  const added = store.add({
    domainId: "music.release",
    mediaType: "music",
    subjectKind: "release",
    subjectId: "deezer:2",
    subjectName: "The Band — Blue Album",
    state: "wanted",
    reason: null,
    runId: null,
  }, "test");
  const calls: string[] = [];
  const report = await core.runWantedAcquire({
    store,
    settings: settingsWith(),
    now: "2026-01-01T00:00:00.000Z",
    runId: "run-apply",
    search: async () => ({
      candidates: [
        candidate(2, "The Band - Blue Album [FLAC]"),
        candidate(3, "The Band - Blue Album MP3 320kbps"),
      ],
    }),
    grab: async (input) => {
      calls.push(input.candidate.origin.release.title);
      return { grabId: "grab-2", state: "sent", clientId: "client-1" };
    },
  });
  assert.equal(report.totals.grabbed, 1);
  assert.equal(report.items[0]?.outcome, "grabbed");
  assert.equal(report.items[0]?.grabId, "grab-2");
  assert.equal(report.items[0]?.approved, 2);
  assert.equal(calls.length, 1);
  assert.match(calls[0] ?? "", /FLAC/);
  assert.equal(store.get(added.item.id)?.state, "grabbed");
  const attempts = core.selectWantedAcquireAttempts({ wantedId: added.item.id });
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0]?.outcome, "grabbed");
  assert.equal(attempts[0]?.run_id, "run-apply");
});

test("a candidate with unknown quality is rejected and records a no-match attempt", async () => {
  const store = new core.WantedStore({
    directory: path.join(stateDir, "wanted-nomatch"),
  });
  const added = store.add({
    domainId: "music.release",
    mediaType: "music",
    subjectKind: "release",
    subjectId: "deezer:3",
    subjectName: "The Band — Blue Album",
    state: "wanted",
    reason: null,
    runId: null,
  }, "test");
  let grabs = 0;
  const report = await core.runWantedAcquire({
    store,
    settings: settingsWith({ retry_after_hours: 12 }),
    now: "2026-01-01T00:00:00.000Z",
    search: async () => ({
      candidates: [candidate(4, "The Band - Blue Album", { categories: [300] })],
    }),
    grab: async () => {
      grabs += 1;
      return { grabId: "unused", state: "sent", clientId: null };
    },
  });
  assert.equal(report.items[0]?.outcome, "no_match");
  assert.equal(report.items[0]?.rejected, 1);
  assert.equal(grabs, 0);
  assert.equal(store.get(added.item.id)?.state, "wanted");
  const attempts = core.selectWantedAcquireAttempts({ wantedId: added.item.id });
  assert.equal(attempts[0]?.outcome, "no_match");

  let searched = 0;
  const skipped = await core.runWantedAcquire({
    store,
    settings: settingsWith({ retry_after_hours: 12 }),
    now: "2026-01-01T06:00:00.000Z",
    search: async () => {
      searched += 1;
      return { candidates: [candidate(4, "The Band - Blue Album", { categories: [300] })] };
    },
    grab: async () => ({ grabId: "unused", state: "sent", clientId: null }),
  });
  assert.equal(skipped.totals.skipped, 1);
  assert.equal(searched, 0);

  const forced = await core.runWantedAcquire({
    store,
    settings: settingsWith({ retry_after_hours: 12 }),
    now: "2026-01-01T06:00:00.000Z",
    force: true,
    search: async () => {
      searched += 1;
      return { candidates: [] };
    },
    grab: async () => ({ grabId: "unused", state: "sent", clientId: null }),
  });
  assert.equal(forced.items[0]?.outcome, "no_match");
  assert.equal(searched, 1);
});

test("movie query parsing and release matching use title, year and provider id", () => {
  assert.deepEqual(core.movieSearchQueryOf("The Man with the Bag (2026)", "tmdb:1137888"), {
    title: "The Man with the Bag",
    year: 2026,
    tmdbId: "1137888",
    query: "The Man with the Bag",
  });
  assert.deepEqual(core.movieSearchQueryOf("You Can See Everything 2026", "imdb:tt1234567"), {
    title: "You Can See Everything",
    year: 2026,
    imdbId: "tt1234567",
    query: "You Can See Everything",
  });
  assert.deepEqual(core.movieSearchQueryOf("A Film Without A Year"), {
    title: "A Film Without A Year",
    year: null,
    query: "A Film Without A Year",
  });
  assert.equal(core.movieSearchQueryOf("   "), null);

  const query = { title: "The Man with the Bag", year: 2026 };
  assert.equal(
    core.movieReleaseMatches(query, "The Man with the Bag 2026 2160p AMZN WEB-DL H 265-FLUX"),
    true,
  );
  assert.equal(
    core.movieReleaseMatches(query, "The Man with the Bag 2160p WEB-DL"),
    true,
    "a release with no stated year still matches the title",
  );
  assert.equal(
    core.movieReleaseMatches(query, "Kristin Chenoweth-The Man With The Bag (The Late Late Show 2021-11-30)-DDC-1080p-h264-2021-SRPx"),
    false,
    "a differing release year is a mismatch",
  );
  assert.equal(core.movieReleaseMatches(query, "Other Film 2026 2160p WEB-DL"), false);
  assert.equal(
    core.movieReleaseMatches(
      { title: "Hot Shots! Höjdarna!", year: 1991, alternativeTitle: "Hot Shots!" },
      "Hot.Shots.1991.1080p.BluRay.x264-GRP",
    ),
    true,
    "the original title alternative matches a release named that way",
  );
  assert.equal(
    core.movieReleaseYearOf("You Can See Everything 2026 REPACK 2160p AMZN WEB-DL DV HDR H 265-CHORTLE"),
    2026,
  );
});

test("a movie dry run sends a movie search, gates year and quality, and previews the winner", async () => {
  const store = new core.WantedStore({ directory: path.join(stateDir, "wanted-movie-dry") });
  store.add({
    domainId: "movie.feature",
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:1137888",
    subjectName: "The Man with the Bag (2026)",
    state: "wanted",
    reason: null,
    runId: null,
  }, "test");
  const base = settingsWith();
  const settings: import("../src/index.js").Settings = {
    ...base,
    media: {
      ...base.media,
      movie: { ...base.media.movie, quality: { ...base.media.movie.quality, profile: "remux-1080p" } },
    },
  };
  const requests: import("../src/index.js").SearchRequest[] = [];
  const report = await core.runWantedAcquire({
    store,
    settings,
    now: "2026-01-01T00:00:00.000Z",
    dryRun: true,
    search: async (request) => {
      requests.push(request);
      return {
        candidates: [
          candidate(6, "The Man with the Bag 2026 1080p AMZN WEB-DL DDP5 1 Atmos H 264-FLUX", { categories: [111] }),
          candidate(7, "The Man with the Bag 2026 2160p AMZN WEB-DL DDP5 1 Atmos DV HDR H 265-FLUX", { categories: [112] }),
          candidate(8, "The Man with the Bag 2021 1080p WEB-DL H 264-GRP", { categories: [111] }),
          candidate(9, "The Man with the Bag 2026 1080p CAM x264-OnlyFlix", { categories: [110] }),
        ],
      };
    },
    grab: async () => {
      throw new Error("a dry run must not grab");
    },
  });
  assert.deepEqual(requests[0], {
    kind: "movie",
    query: "The Man with the Bag",
    year: 2026,
    tmdbId: "1137888",
    limit: settings.acquisition.auto.search_limit,
  });
  assert.equal(report.items[0]?.outcome, "preview");
  assert.equal(report.items[0]?.considered, 4);
  assert.equal(report.items[0]?.approved, 1);
  assert.equal(report.items[0]?.selected?.title, "The Man with the Bag 2026 2160p AMZN WEB-DL DDP5 1 Atmos DV HDR H 265-FLUX");
  assert.equal(report.items[0]?.selected?.rating?.label, "WEB 2160p");
  const byIndex = new Map(report.items[0]?.candidates.map((entry) => [entry.guid, entry] as const));
  assert.equal(byIndex.get("guid-6")?.outcome, "rejected");
  assert.equal(byIndex.get("guid-6")?.gate, "quality_not_allowed");
  assert.equal(byIndex.get("guid-8")?.outcome, "rejected");
  assert.match(byIndex.get("guid-8")?.reason ?? "", /year 2021 does not match the wanted year 2026/);
  assert.equal(byIndex.get("guid-9")?.outcome, "rejected");
  assert.equal(byIndex.get("guid-9")?.gate, "quality_unknown");
});

test("a localized wanted title searches the original title when the display query finds nothing", async () => {
  const store = new core.WantedStore({ directory: path.join(stateDir, "wanted-localized-title") });
  const added = store.add({
    domainId: "movie.feature",
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:9595",
    subjectName: "Hot Shots! Höjdarna! (1991)",
    originalTitle: "Hot Shots!",
    state: "wanted",
    reason: "wanted from Discover",
    runId: null,
  }, "test");
  const queries: string[] = [];
  const report = await core.runWantedAcquire({
    store,
    settings: settingsWith(),
    now: "2026-01-01T00:00:00.000Z",
    dryRun: true,
    search: async (request) => {
      queries.push(request.query ?? "");
      return request.query === "Hot Shots!"
        ? {
            candidates: [
              candidate(20, "Hot.Shots.1991.1080p.BluRay.x264-GRP", { categories: [111] }),
            ],
          }
        : { candidates: [] };
    },
  });
  assert.deepEqual(queries, ["Hot Shots! Höjdarna!", "Hot Shots!"]);
  assert.equal(added.item.originalTitle, "Hot Shots!");
  assert.equal(report.items[0]?.outcome, "preview");
  assert.equal(report.items[0]?.selected?.title, "Hot.Shots.1991.1080p.BluRay.x264-GRP");
});

test("a movie apply records a movie decision, grabs the winner and moves wanted to grabbed", async () => {
  const store = new core.WantedStore({ directory: path.join(stateDir, "wanted-movie-apply") });
  const added = store.add({
    domainId: "movie.feature",
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:1765072",
    subjectName: "You Can See Everything (2026)",
    state: "wanted",
    reason: null,
    runId: null,
  }, "test");
  const grabbed: string[] = [];
  const report = await core.runWantedAcquire({
    store,
    settings: settingsWith({ max_grabs_per_run: 5 }),
    now: "2026-01-01T00:00:00.000Z",
    runId: "run-movie-apply",
    search: async () => ({
      candidates: [
        candidate(30, "You Can See Everything 2026 1080p WEBRip x265-DH", { categories: [111] }),
        candidate(31, "You Can See Everything 2026 2160p AMZN WEB-DL DDP5 1 Atmos DV H 265-CHORTLE", { categories: [112] }),
      ],
    }),
    grab: async (input) => {
      grabbed.push(input.candidate.origin.release.title);
      return { grabId: "grab-movie-1", state: "sent", clientId: "client-1" };
    },
  });
  assert.equal(report.totals.grabbed, 1);
  assert.equal(report.items[0]?.outcome, "grabbed");
  assert.equal(report.items[0]?.grabId, "grab-movie-1");
  assert.equal(grabbed.length, 1);
  assert.match(grabbed[0] ?? "", /2160p/);
  assert.equal(store.get(added.item.id)?.state, "grabbed");
  const decision = report.items[0]?.decisionId === null || report.items[0]?.decisionId === undefined
    ? null
    : core.getDecision(report.items[0].decisionId);
  assert.equal(decision?.mediaType, "movie");
  assert.equal(decision?.subjectId, "tmdb:1765072");
  assert.equal(decision?.quality?.label, "WEB 2160p");
  const attempts = core.selectWantedAcquireAttempts({ wantedId: added.item.id });
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0]?.outcome, "grabbed");
});

test("a quality ceiling rejects candidates above it unless the item asks for the best quality", async () => {
  const base = settingsWith();
  const settings: import("../src/index.js").Settings = {
    ...base,
    media: {
      ...base.media,
      movie: {
        ...base.media.movie,
        quality: { ...base.media.movie.quality, ceiling: "web-1080p" },
      },
    },
  };
  const candidates = () => [
    candidate(50, "Ceiling Film 2026 1080p WEB-DL H 264-GRP", { categories: [111] }),
    candidate(51, "Ceiling Film 2026 2160p WEB-DL H 265-GRP", { categories: [112] }),
  ];

  const gated = new core.WantedStore({ directory: path.join(stateDir, "wanted-ceiling-gated") });
  gated.add({
    domainId: "movie.feature",
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:900",
    subjectName: "Ceiling Film (2026)",
    state: "wanted",
    reason: null,
    runId: null,
  }, "test");
  const gatedReport = await core.runWantedAcquire({
    store: gated,
    settings,
    now: "2026-01-01T00:00:00.000Z",
    dryRun: true,
    search: async () => ({ candidates: candidates() }),
    grab: async () => {
      throw new Error("a dry run must not grab");
    },
  });
  assert.equal(gatedReport.items[0]?.approved, 1);
  assert.equal(gatedReport.items[0]?.selected?.title, "Ceiling Film 2026 1080p WEB-DL H 264-GRP");
  const aboveCeiling = gatedReport.items[0]?.candidates.find((entry) => entry.guid === "guid-51");
  assert.equal(aboveCeiling?.outcome, "rejected");
  assert.equal(aboveCeiling?.gate, "quality_not_allowed");
  assert.match(aboveCeiling?.reason ?? "", /above the movie quality ceiling rank 8/);

  const best = new core.WantedStore({ directory: path.join(stateDir, "wanted-ceiling-best") });
  best.add({
    domainId: "movie.feature",
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:900",
    subjectName: "Ceiling Film (2026)",
    state: "wanted",
    reason: null,
    runId: null,
    quality: "best",
  }, "test");
  const bestReport = await core.runWantedAcquire({
    store: best,
    settings,
    now: "2026-01-01T00:00:00.000Z",
    dryRun: true,
    search: async () => ({ candidates: candidates() }),
    grab: async () => {
      throw new Error("a dry run must not grab");
    },
  });
  assert.equal(bestReport.items[0]?.approved, 2);
  assert.equal(bestReport.items[0]?.selected?.title, "Ceiling Film 2026 2160p WEB-DL H 265-GRP");
  assert.equal(bestReport.items[0]?.selected?.rating?.label, "WEB 2160p");
});

test("tv query parsing reads series, season pack and episode coordinates", () => {
  assert.deepEqual(core.tvSearchQueryOf("The Show S01", "tmdb:1399:s01"), {
    seriesTitle: "The Show",
    seriesKey: "tmdb:1399",
    season: 1,
    episodes: [],
    absolute: null,
    query: "The Show",
  });
  assert.deepEqual(core.tvSearchQueryOf("The Show S01E02", "tmdb:1399:s01e2"), {
    seriesTitle: "The Show",
    seriesKey: "tmdb:1399",
    season: 1,
    episodes: [2],
    absolute: null,
    query: "The Show",
  });
  assert.deepEqual(core.tvSearchQueryOf("The Show #12", "tmdb:1399:absolute-12"), {
    seriesTitle: "The Show",
    seriesKey: "tmdb:1399",
    season: null,
    episodes: [],
    absolute: 12,
    query: "The Show",
  });
  assert.equal(core.tvSearchQueryOf("The Show"), null, "no coordinates is not a query");
  assert.equal(core.tvSearchQueryOf("   "), null);

  const pack = { seriesTitle: "The Show", season: 1, episodes: [], absolute: null };
  assert.equal(core.tvReleaseMatches(pack, "The.Show.S01.1080p.WEB-DL.H264-GRP"), true);
  assert.equal(
    core.tvReleaseMatches(pack, "The.Show.S01E01.1080p.WEB-DL.H264-GRP"),
    false,
    "an episode release does not satisfy a season pack",
  );
  assert.equal(core.tvReleaseMatches(pack, "Other.Show.S01.1080p.WEB-DL"), false);
  assert.equal(
    core.tvReleaseMatches(pack, "The.Show.S01-S03.1080p.WEB-DL"),
    false,
    "a multi-season boxset is not one season pack",
  );

  const episode = { seriesTitle: "The Show", season: 1, episodes: [2], absolute: null };
  assert.equal(core.tvReleaseMatches(episode, "The.Show.S01E02.1080p.WEB-DL.H264-GRP"), true);
  assert.equal(core.tvReleaseMatches(episode, "The.Show.S01E03.1080p.WEB-DL.H264-GRP"), false);
  assert.equal(core.tvReleaseMatches(episode, "The.Show.S01.1080p.WEB-DL"), false);
  assert.deepEqual(core.tvQualityOf("The.Show.S01E02.720p.HDTV.x264-GRP"), {
    source: "hdtv",
    resolution: "720p",
  });
});

test("a tv season pack wanted item is searched by season and grabs the pack, not an episode", async () => {
  const store = new core.WantedStore({ directory: path.join(stateDir, "wanted-tv-pack") });
  const added = store.add({
    domainId: "tv.episode",
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "tmdb:1399:s01",
    subjectName: "The Show S01",
    state: "wanted",
    reason: null,
    runId: null,
  }, "test");
  const requests: import("../src/index.js").SearchRequest[] = [];
  const grabs: string[] = [];
  const report = await core.runWantedAcquire({
    store,
    settings: settingsWith(),
    now: "2026-01-01T00:00:00.000Z",
    search: async (request) => {
      requests.push(request);
      return {
        candidates: [
          candidate(70, "The.Show.S01.1080p.WEB-DL.H264-GRP", { categories: [211] }),
          candidate(71, "The.Show.S01E01.1080p.WEB-DL.H264-GRP", { categories: [211] }),
          candidate(72, "Other.Show.S01.1080p.WEB-DL.H264-GRP", { categories: [211] }),
        ],
      };
    },
    grab: async (input) => {
      grabs.push(input.candidate.origin.release.title);
      return { grabId: "grab-tv-1", state: "sent", clientId: "client-1" };
    },
  });
  assert.deepEqual(requests[0], {
    kind: "tv",
    query: "The Show",
    season: 1,
    limit: settingsWith().acquisition.auto.search_limit,
  });
  assert.equal(report.totals.grabbed, 1);
  assert.equal(report.items[0]?.outcome, "grabbed");
  assert.deepEqual(grabs, ["The.Show.S01.1080p.WEB-DL.H264-GRP"]);
  assert.equal(store.get(added.item.id)?.state, "grabbed");
});

test("a tv season pack falls back to a season-text search when the tracker ignores season", async () => {
  const store = new core.WantedStore({ directory: path.join(stateDir, "wanted-tv-fallback") });
  const added = store.add({
    domainId: "tv.episode",
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "tmdb:456:s35",
    subjectName: "The Simpsons S35",
    state: "wanted",
    reason: "forward tracking",
    runId: null,
    origin: "tracking",
  }, "test");
  const requests: import("../src/index.js").SearchRequest[] = [];
  const grabs: string[] = [];
  const report = await core.runWantedAcquire({
    store,
    settings: settingsWith(),
    now: "2026-01-01T00:00:00.000Z",
    search: async (request) => {
      requests.push(request);
      return {
        candidates:
          request.query === "The Simpsons S35"
            ? [candidate(81, "The.Simpsons.S35.1080p.WEB-DL.H264-GRP", { categories: [211] })]
            : [
                candidate(80, "The.Simpsons.S38E11.1080p.x265-ELiTE", { categories: [211] }),
                candidate(79, "The.Simpsons.S37.1080p.WEBRip.x265-DH", { categories: [211] }),
              ],
      };
    },
    grab: async (input) => {
      grabs.push(input.candidate.origin.release.title);
      return { grabId: "grab-tv-fallback", state: "sent", clientId: "client-1" };
    },
  });
  assert.deepEqual(requests, [
    {
      kind: "tv",
      query: "The Simpsons",
      season: 35,
      limit: settingsWith().acquisition.auto.search_limit,
    },
    {
      kind: "tv",
      query: "The Simpsons S35",
      season: 35,
      limit: settingsWith().acquisition.auto.search_limit,
    },
  ]);
  assert.equal(report.totals.grabbed, 1);
  assert.deepEqual(grabs, ["The.Simpsons.S35.1080p.WEB-DL.H264-GRP"]);
  assert.equal(store.get(added.item.id)?.state, "grabbed");
});

test("a fallback search whose candidates are all rejected reports those candidates, not the first feed", async () => {
  const store = new core.WantedStore({ directory: path.join(stateDir, "wanted-tv-fallback-report") });
  store.add({
    domainId: "tv.episode",
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "tmdb:456:s27e1",
    subjectName: "The Simpsons S27E1",
    state: "wanted",
    reason: "missing episode",
    runId: null,
    origin: "tracking",
  }, "test");
  const requests: import("../src/index.js").SearchRequest[] = [];
  const report = await core.runWantedAcquire({
    store,
    settings: settingsWith(),
    now: "2026-01-01T00:00:00.000Z",
    dryRun: true,
    search: async (request) => {
      requests.push(request);
      return {
        candidates:
          request.query === "The Simpsons S27E01"
            ? [candidate(90, "The.Simpsons.S27E01.1080p.WEB.H264-BATV", { categories: [211], seeders: 0 })]
            : [candidate(89, "The.Simpsons.S38E11.1080p.x265-ELiTE", { categories: [211] })],
      };
    },
    grab: async () => {
      throw new Error("a dry run must not grab");
    },
  });
  assert.deepEqual(requests.map((request) => request.query), [
    "The Simpsons",
    "The Simpsons S27E01",
  ]);
  assert.equal(report.items[0]?.outcome, "preview");
  assert.equal(report.items[0]?.reason, "no approved candidate");
  assert.equal(report.items[0]?.considered, 1);
  assert.equal(report.items[0]?.approved, 0);
  assert.equal(report.items[0]?.rejected, 1);
  assert.equal(report.items[0]?.candidates[0]?.title, "The.Simpsons.S27E01.1080p.WEB.H264-BATV");
});

test("a single tv episode wanted item searches with its episode and matches that episode", async () => {
  const store = new core.WantedStore({ directory: path.join(stateDir, "wanted-tv-episode") });
  store.add({
    domainId: "tv.episode",
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "tvdb:81189:s01e2",
    subjectName: "The Show S01E02",
    state: "wanted",
    reason: null,
    runId: null,
  }, "test");
  const requests: import("../src/index.js").SearchRequest[] = [];
  const report = await core.runWantedAcquire({
    store,
    settings: settingsWith(),
    now: "2026-01-01T00:00:00.000Z",
    dryRun: true,
    search: async (request) => {
      requests.push(request);
      return {
        candidates: [
          candidate(73, "The.Show.S01E02.1080p.WEB-DL.H264-GRP", { categories: [211] }),
          candidate(74, "The.Show.S01E03.1080p.WEB-DL.H264-GRP", { categories: [211] }),
          candidate(75, "The.Show.S01.1080p.WEB-DL.H264-GRP", { categories: [211] }),
        ],
      };
    },
    grab: async () => {
      throw new Error("a dry run must not grab");
    },
  });
  assert.deepEqual(requests[0], {
    kind: "tv",
    query: "The Show",
    season: 1,
    episode: 2,
    limit: settingsWith().acquisition.auto.search_limit,
  });
  assert.equal(report.items[0]?.outcome, "preview");
  assert.equal(report.items[0]?.approved, 1);
  assert.equal(report.items[0]?.selected?.title, "The.Show.S01E02.1080p.WEB-DL.H264-GRP");
});

test("cooldown skips do not consume the per-run item search budget", async () => {
  const store = new core.WantedStore({
    directory: path.join(stateDir, "wanted-tv-starved"),
  });
  for (const index of [1, 2]) {
    store.add(
      {
        domainId: "music.release",
        mediaType: "music",
        subjectKind: "release",
        subjectId: `deezer:starved-${index}`,
        subjectName: "The Band — Blue Album",
        state: "wanted",
        reason: null,
        runId: null,
        at: "2026-01-01T00:00:00.000Z",
      },
      "test",
    );
  }
  const seed = await core.runWantedAcquire({
    store,
    settings: settingsWith({ retry_after_hours: 12 }),
    now: "2026-01-01T02:00:00.000Z",
    search: async () => ({ candidates: [] }),
  });
  assert.equal(seed.totals.noMatch, 2);

  store.add(
    {
      domainId: "tv.episode",
      mediaType: "tv",
      subjectKind: "episode",
      subjectId: "tmdb:456:s35",
      subjectName: "The Simpsons S35",
      state: "wanted",
      reason: "forward tracking",
      runId: null,
      origin: "tracking",
      at: "2026-01-01T01:00:00.000Z",
    },
    "test",
  );
  const requests: import("../src/index.js").SearchRequest[] = [];
  const report = await core.runWantedAcquire({
    store,
    settings: settingsWith({ max_items_per_run: 1, retry_after_hours: 12 }),
    now: "2026-01-01T03:00:00.000Z",
    search: async (request) => {
      requests.push(request);
      return { candidates: [] };
    },
  });
  assert.ok(requests.length >= 1);
  assert.ok(requests.every((request) => request.kind === "tv"));
  assert.equal(requests[0]?.query, "The Simpsons");
  const tv = report.items.find((item) => item.subjectId === "tmdb:456:s35");
  assert.equal(tv?.outcome, "no_match");
  assert.equal(
    report.items.filter(
      (item) =>
        item.outcome === "skipped" &&
        item.reason === "waiting for the retry cooldown after the last attempt",
    ).length,
    2,
  );
});

test("the per-run item limit still bounds how many searchable items are searched", async () => {
  const store = new core.WantedStore({
    directory: path.join(stateDir, "wanted-tv-limit"),
  });
  for (const season of [35, 36, 37]) {
    store.add(
      {
        domainId: "tv.episode",
        mediaType: "tv",
        subjectKind: "episode",
        subjectId: `tmdb:777:s${season}`,
        subjectName: `Other Show S${season}`,
        state: "wanted",
        reason: "forward tracking",
        runId: null,
        origin: "tracking",
        at: `2026-01-01T0${season - 35}:00:00.000Z`,
      },
      "test",
    );
  }
  const requests: import("../src/index.js").SearchRequest[] = [];
  const report = await core.runWantedAcquire({
    store,
    settings: settingsWith({ max_items_per_run: 1 }),
    now: "2026-01-01T05:00:00.000Z",
    search: async (request) => {
      requests.push(request);
      return { candidates: [] };
    },
  });
  assert.ok(
    requests.every(
      (request) =>
        request.kind === "tv" &&
        request.query?.startsWith("Other Show") === true &&
        !request.query?.includes("S36") &&
        !request.query?.includes("S37"),
    ),
    `only the first item may be searched: ${JSON.stringify(requests)}`,
  );
  assert.equal(report.totals.noMatch, 1);
  assert.equal(
    report.items.filter((item) => item.reason === "per-run item limit reached").length,
    2,
  );
});

test("grab failure keeps the wanted item active and journals the error", async () => {
  const store = new core.WantedStore({
    directory: path.join(stateDir, "wanted-fail"),
  });
  const added = store.add({
    domainId: "music.release",
    mediaType: "music",
    subjectKind: "release",
    subjectId: "deezer:4",
    subjectName: "The Band — Blue Album",
    state: "wanted",
    reason: null,
    runId: null,
  }, "test");
  const report = await core.runWantedAcquire({
    store,
    settings: settingsWith(),
    now: "2026-01-01T00:00:00.000Z",
    search: async () => ({ candidates: [candidate(5, "The Band - Blue Album [FLAC]")] }),
    grab: async () => {
      throw new Error("download client refused");
    },
  });
  assert.equal(report.items[0]?.outcome, "error");
  assert.match(report.items[0]?.reason ?? "", /download client refused/);
  assert.equal(store.get(added.item.id)?.state, "wanted");
  const attempts = core.selectWantedAcquireAttempts({ wantedId: added.item.id });
  assert.equal(attempts[0]?.outcome, "error");
  assert.equal(attempts[0]?.decision_id !== null, true);
});
