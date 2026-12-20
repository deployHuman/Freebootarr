import assert from "node:assert/strict";
import test from "node:test";

import type { ScreenEpisode, ScreenSeason } from "../src/metadata/screen.js";
import {
  airedTvSeasons,
  planTvTracking,
  type TvTrackingInput,
} from "../src/library/tv-tracking.js";

const NOW = "2026-12-18T10:00:00.000Z";

function season(seasonNumber: number, airDate: string | null = "2020-01-01"): ScreenSeason {
  return {
    seriesId: "456",
    seasonNumber,
    name: seasonNumber === 0 ? "Specials" : `Season ${seasonNumber}`,
    overview: null,
    airDate,
    episodeCount: seasonNumber === 0 ? 3 : 22,
    poster: null,
  };
}

function episode(
  seasonNumber: number,
  episodeNumber: number,
  airDate: string | null = "2020-01-01",
): ScreenEpisode {
  return {
    seriesId: "456",
    seasonNumber,
    episodeNumber,
    title: `Episode ${episodeNumber}`,
    overview: null,
    airDate,
    runtimeMinutes: null,
    still: null,
  };
}

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, index) => from + index);
}

function input(overrides: Partial<TvTrackingInput>): TvTrackingInput {
  return {
    series: {
      catalogKey: "tv:series:tmdb:456",
      seriesId: "tmdb:456",
      seriesName: "The Simpsons",
      tracking: "future",
    },
    seasons: [season(1), season(2), season(3)],
    ownedSeasons: [],
    wantedSeasons: [],
    now: NOW,
    ...overrides,
  };
}

test("aired seasons ignore specials, empty seasons and unaired dates", () => {
  const seasons: ScreenSeason[] = [
    season(0),
    season(1, "2020-01-01"),
    { ...season(2), episodeCount: 0 },
    season(3, "2027-01-01"),
    season(4, null),
  ];
  assert.deepEqual(airedTvSeasons(seasons, NOW), [1]);
  assert.deepEqual(
    airedTvSeasons([
      { ...season(1), airDate: null, episodeCount: 8 },
      { ...season(2), airDate: null, episodeCount: null },
    ], NOW),
    [1, 2],
  );
});

test("future starts after the latest owned season and pursues only the new season", () => {
  const plan = planTvTracking(
    input({
      seasons: [season(0), ...range(1, 35).map((number) => season(number))],
      ownedSeasons: range(1, 34),
    }),
  );
  assert.equal(plan.tracking, "future");
  assert.equal(plan.latestCoveredSeason, 34);
  assert.equal(plan.latestAiredSeason, 35);
  assert.deepEqual(plan.seasons.map((entry) => entry.season), [35]);
  assert.deepEqual(plan.items, [
    {
      domainId: "tv.episode",
      mediaType: "tv",
      subjectKind: "episode",
      subjectId: "tmdb:456:s35",
      subjectName: "The Simpsons S35",
      state: "wanted",
      reason: "forward tracking",
      reasonCode: "forward-tracking",
      runId: null,
      origin: "tracking",
      at: NOW,
    },
  ]);
});

test("future counts an already-wanted season as covered and starts at the latest aired when none is", () => {
  const covered = planTvTracking(
    input({
      seasons: range(1, 4).map((number) => season(number)),
      ownedSeasons: [1, 2],
      wantedSeasons: [3],
    }),
  );
  assert.equal(covered.latestCoveredSeason, 3);
  assert.deepEqual(covered.seasons.map((entry) => entry.season), [4]);

  const empty = planTvTracking(
    input({
      seasons: range(1, 10).map((number) => season(number)),
    }),
  );
  assert.equal(empty.latestCoveredSeason, null);
  assert.equal(empty.latestAiredSeason, 10);
  assert.deepEqual(empty.items.map((item) => item.subjectId), ["tmdb:456:s10"]);
});

test("future does not backfill gaps inside owned seasons and stops when nothing new aired", () => {
  const plan = planTvTracking(
    input({
      seasons: [season(1), season(2)],
      ownedSeasons: [1],
    }),
  );
  assert.equal(plan.latestCoveredSeason, 1);
  assert.equal(plan.latestAiredSeason, 2);
  assert.deepEqual(plan.seasons.map((entry) => entry.season), [2]);

  const behind = planTvTracking(
    input({
      seasons: [season(1), season(2)],
      ownedSeasons: [1, 2],
    }),
  );
  assert.deepEqual(behind.items, []);
  assert.deepEqual(behind.seasons, []);
});

test("all pursues missing whole seasons and future seasons but never re-adds a wanted season", () => {
  const plan = planTvTracking(
    input({
      series: {
        catalogKey: "tv:series:tmdb:456",
        seriesId: "tmdb:456",
        seriesName: "The Simpsons",
        tracking: "all",
      },
      seasons: [season(0), ...range(1, 5).map((number) => season(number))],
      ownedSeasons: [1, 3],
      wantedSeasons: [4],
    }),
  );
  assert.equal(plan.tracking, "all");
  assert.deepEqual(plan.seasons.map((entry) => entry.season), [2, 5]);
  assert.deepEqual(plan.seasons.map((entry) => entry.reason), [
    "missing-season",
    "missing-season",
  ]);
  assert.deepEqual(plan.items.map((item) => [item.subjectId, item.reason]), [
    ["tmdb:456:s2", "missing season"],
    ["tmdb:456:s5", "missing season"],
  ]);
});

test("all adds missing aired episodes inside an owned season and never splits a missing season", () => {
  const seasonsWithEpisodes: ScreenSeason[] = [
    {
      ...season(1),
      episodes: range(1, 4).map((number) => episode(1, number)),
    },
    {
      ...season(2),
      episodes: range(1, 3).map((number) => episode(2, number)),
    },
  ];
  const plan = planTvTracking(
    input({
      series: {
        catalogKey: "tv:series:tmdb:456",
        seriesId: "tmdb:456",
        seriesName: "The Simpsons",
        tracking: "all",
      },
      seasons: seasonsWithEpisodes,
      ownedSeasons: [1],
      ownedEpisodes: { 1: [1, 3] },
    }),
  );
  // Season 1 is owned: its missing E2/E4 are individual episodes. Season 2 is
  // wholly missing: one season pack, not three episodes.
  assert.deepEqual(plan.seasons.map((entry) => entry.subjectId), ["tmdb:456:s2"]);
  assert.deepEqual(plan.episodes, [
    {
      season: 1,
      episode: 2,
      subjectId: "tmdb:456:s1e2",
      subjectName: "The Simpsons S1E2",
    },
    {
      season: 1,
      episode: 4,
      subjectId: "tmdb:456:s1e4",
      subjectName: "The Simpsons S1E4",
    },
  ]);
  assert.deepEqual(plan.items.map((item) => [item.subjectId, item.reason]), [
    ["tmdb:456:s2", "missing season"],
    ["tmdb:456:s1e2", "missing episode"],
    ["tmdb:456:s1e4", "missing episode"],
  ]);
  assert.equal(plan.items[1]?.origin, "tracking");
});

test("all skips episode gaps that are already covered or wanted, or inside a season pack", () => {
  const seasonsWithEpisodes: ScreenSeason[] = [1, 2, 3].map((number) => ({
    ...season(number),
    episodes: range(1, 3).map((episodeNumber) => episode(number, episodeNumber)),
  }));
  const plan = planTvTracking(
    input({
      series: {
        catalogKey: "tv:series:tmdb:456",
        seriesId: "tmdb:456",
        seriesName: "The Simpsons",
        tracking: "all",
      },
      seasons: seasonsWithEpisodes,
      ownedSeasons: [1, 2, 3],
      ownedEpisodes: { 1: [1, 2], 2: [1, 2, 3] },
      seasonPackSeasons: [3],
      wantedEpisodes: { 1: [3] },
    }),
  );
  assert.deepEqual(plan.seasons, []);
  assert.deepEqual(plan.episodes, []);
  assert.deepEqual(plan.items, []);
});

test("all only adds aired episodes and future never adds episodes", () => {
  const seasonsWithEpisodes: ScreenSeason[] = [
    {
      ...season(1),
      episodes: [
        episode(1, 1, "2020-01-01"),
        episode(1, 2, "2020-01-08"),
        episode(1, 3, "2099-01-01"),
        episode(1, 4, null),
      ],
    },
  ];
  const all = planTvTracking(
    input({
      series: {
        catalogKey: "tv:series:tmdb:456",
        seriesId: "tmdb:456",
        seriesName: "The Simpsons",
        tracking: "all",
      },
      seasons: seasonsWithEpisodes,
      ownedSeasons: [1],
      ownedEpisodes: { 1: [1] },
    }),
  );
  assert.deepEqual(all.episodes.map((entry) => entry.episode), [2, 4]);

  const future = planTvTracking(
    input({
      series: {
        catalogKey: "tv:series:tmdb:456",
        seriesId: "tmdb:456",
        seriesName: "The Simpsons",
        tracking: "future",
      },
      seasons: seasonsWithEpisodes,
      ownedSeasons: [1],
      ownedEpisodes: { 1: [1] },
    }),
  );
  assert.deepEqual(future.episodes, []);
  assert.deepEqual(future.items, []);
});

test("all does not guess missing episodes when the provider gave no episode list", () => {
  const plan = planTvTracking(
    input({
      series: {
        catalogKey: "tv:series:tmdb:456",
        seriesId: "tmdb:456",
        seriesName: "The Simpsons",
        tracking: "all",
      },
      seasons: [season(1)],
      ownedSeasons: [1],
      ownedEpisodes: { 1: [1, 2] },
    }),
  );
  assert.deepEqual(plan.episodes, []);
  assert.deepEqual(plan.items, []);
});
