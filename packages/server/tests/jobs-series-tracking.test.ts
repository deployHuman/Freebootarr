import assert from "node:assert/strict";
import test from "node:test";

import {
  NOOP_LOGGER,
  wantedId,
  type JobContext,
  type MediaType,
  type ScreenSeason,
  type Settings,
  type SubjectMetadataRecord,
  type SubjectPolicyRecord,
  type WantedAddManyResult,
  type WantedItem,
  type WantedItemInput,
  type WantedStore,
} from "@freebootarr/core";
import {
  createSeriesTrackingHandler,
  type SeriesTrackingSummary,
} from "../src/jobs/series-tracking.js";

const NOW = "2026-12-18T10:00:00.000Z";
const KEY = "tv:series:tmdb:456";

function context(signal = new AbortController().signal): JobContext {
  return { now: Date.parse(NOW), signal, log: NOOP_LOGGER, emit: () => undefined };
}

function season(seasonNumber: number, airDate = "2020-01-01"): ScreenSeason {
  return {
    seriesId: "456",
    seasonNumber,
    name: `Season ${seasonNumber}`,
    overview: null,
    airDate,
    episodeCount: 22,
    poster: null,
  };
}

function policy(
  overrides: Partial<SubjectPolicyRecord> = {},
): SubjectPolicyRecord {
  return {
    catalogKey: KEY,
    mediaType: "tv",
    subjectKind: "series",
    subjectId: "tmdb:456",
    tracking: "future",
    favourite: false,
    priority: 0,
    origin: "manual",
    reason: null,
    createdAt: NOW,
    updatedAt: NOW,
    updatedBy: "test",
    ...overrides,
  };
}

function metadata(seasons: ScreenSeason[]): SubjectMetadataRecord {
  return {
    catalogKey: KEY,
    mediaType: "tv",
    subjectKind: "series",
    subjectId: "tmdb:456",
    name: "The Simpsons",
    sortName: null,
    year: 1989,
    overview: null,
    provider: "tmdb",
    providerId: "456",
    poster: null,
    backdrop: null,
    details: { seasons } as never,
    artwork: [],
    localNfoPath: null,
    localArt: [],
    provenance: {},
    state: "online",
    fetchedAt: NOW,
    updatedAt: NOW,
  };
}

function coverageOf(
  overrides: Partial<import("../src/jobs/series-tracking.js").SeriesTrackingCoverage> = {},
): import("../src/jobs/series-tracking.js").SeriesTrackingCoverage {
  return {
    ownedSeasons: [],
    ownedEpisodes: {},
    seasonPackSeasons: [],
    ...overrides,
  };
}

function listingOf(
  episodesBySeason: Record<number, readonly { readonly episodeNumber: number; readonly airDate: string | null }[]>,
): import("../src/library-metadata.js").SeriesEpisodeListing {
  return {
    episodesBySeason: new Map(
      Object.entries(episodesBySeason).map(([season, episodes]) => [
        Number(season),
        episodes.map((episode) => ({
          seriesId: "456",
          seasonNumber: Number(season),
          episodeNumber: episode.episodeNumber,
          title: `Episode ${episode.episodeNumber}`,
          overview: null,
          airDate: episode.airDate,
          runtimeMinutes: null,
          still: null,
        })),
      ]),
    ),
    failedSeasons: [],
  };
}

function storeOf(options: {
  readonly existing?: readonly WantedItem[];
  readonly refused?: readonly string[];
} = {}): {
  readonly store: Pick<WantedStore, "list" | "addMany">;
  readonly added: WantedItemInput[];
} {
  const added: WantedItemInput[] = [];
  const existing = options.existing ?? [];
  const refusedIds = new Set(options.refused ?? []);
  return {
    added,
    store: {
      list: () => [...existing],
      addMany: (inputs): WantedAddManyResult => {
        added.push(...inputs);
        const created = inputs.filter(
          (input) => !refusedIds.has(wantedId(input.domainId, input.subjectId)),
        );
        return {
          items: [],
          created: created.length,
          createdIds: created.map((input) => wantedId(input.domainId, input.subjectId)),
          refused: inputs
            .filter((input) => refusedIds.has(wantedId(input.domainId, input.subjectId)))
            .map((input) => ({
              id: wantedId(input.domainId, input.subjectId),
              mediaType: input.mediaType,
              reason: "total" as const,
              limit: 1,
              used: 1,
              message: "wanted total cap reached: 1/1",
            })),
        };
      },
    },
  };
}

test("series tracking refreshes tracked TV policies and adds future season packs", async () => {
  let refreshKeys: readonly string[] = [];
  const { store, added } = storeOf();
  const handler = createSeriesTrackingHandler({
    composition: {
      refreshSeries: async (keys) => {
        refreshKeys = keys;
        return {
          dryRun: false,
          scanned: keys.length,
          written: keys.length,
          local: 0,
          online: keys.length,
          review: 0,
          missing: 0,
          skipped: 0,
          errors: 0,
          items: [],
        };
      },
    },
    policies: () => [
      policy(),
      policy({ catalogKey: "tv:series:tmdb:9", subjectId: "tmdb:9", tracking: "owned" }),
      policy({ catalogKey: "movie:movie:tmdb:603", mediaType: "movie", subjectKind: "movie", subjectId: "tmdb:603" }),
    ],
    metadata: () => metadata([season(1), season(2), season(3), season(4, "2027-01-01")]),
    coverage: () => coverageOf({ ownedSeasons: [1, 2] }),
    store,
    acquisitionEnabled: () => true,
    settings: {} as Settings,
    now: () => NOW,
  });

  const summary = (await handler(context())) as SeriesTrackingSummary;
  assert.deepEqual(refreshKeys, [KEY]);
  assert.equal(summary.scanned, 1);
  assert.equal(summary.refreshed, 1);
  assert.equal(summary.created, 1);
  assert.equal(summary.policies[0]?.action, "synced");
  assert.equal(summary.policies[0]?.latestCoveredSeason, 2);
  assert.equal(summary.policies[0]?.latestAiredSeason, 3);
  assert.deepEqual(summary.policies[0]?.seasons.map((entry) => entry.season), [3]);
  assert.equal(added.length, 1);
  assert.equal(added[0]?.subjectId, "tmdb:456:s3");
  assert.equal(added[0]?.subjectName, "The Simpsons S3");
  assert.equal(added[0]?.reason, "forward tracking");
  assert.equal(added[0]?.origin, "tracking");
  assert.equal(added[0]?.state, "wanted");
});

test("series tracking all mode adds missing whole seasons and reports wanted-cap refusals", async () => {
  const wantedSeason: WantedItem = {
    id: wantedId("tv.episode", "tmdb:456:s4"),
    domainId: "tv.episode",
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "tmdb:456:s4",
    subjectName: "The Simpsons S4",
    state: "wanted",
    reason: null,
    createdAt: NOW,
    updatedAt: NOW,
    runId: null,
    origin: "manual",
  };
  const { store, added } = storeOf({
    existing: [wantedSeason],
    refused: [wantedId("tv.episode", "tmdb:456:s5")],
  });
  const handler = createSeriesTrackingHandler({
    composition: {
      refreshSeries: async () => ({
        dryRun: false,
        scanned: 0,
        written: 0,
        local: 0,
        online: 0,
        review: 0,
        missing: 0,
        skipped: 0,
        errors: 0,
        items: [],
      }),
    },
    policies: () => [policy({ tracking: "all" })],
    metadata: () => metadata([season(1), season(2), season(3), season(4), season(5)]),
    coverage: () => coverageOf({ ownedSeasons: [1, 3] }),
    store,
    acquisitionEnabled: () => true,
    settings: {} as Settings,
    now: () => NOW,
  });

  const summary = (await handler(context())) as SeriesTrackingSummary;
  assert.deepEqual(added.map((item) => item.subjectId), ["tmdb:456:s2", "tmdb:456:s5"]);
  assert.equal(summary.created, 1);
  assert.equal(summary.refused, 1);
  assert.equal(summary.existing, 0);
  assert.equal(summary.policies[0]?.action, "synced");
  assert.deepEqual(
    summary.policies[0]?.seasons.map((entry) => [entry.season, entry.action]),
    [
      [2, "created"],
      [5, "refused"],
    ],
  );
  assert.match(summary.policies[0]?.seasons[1]?.message ?? "", /total cap/);
});

test("series tracking skips without refreshing when TV acquisition is off", async () => {
  let refreshed = false;
  const { store, added } = storeOf();
  const handler = createSeriesTrackingHandler({
    composition: {
      refreshSeries: async () => {
        refreshed = true;
        throw new Error("should not refresh");
      },
    },
    policies: () => [policy()],
    metadata: () => metadata([season(1), season(2)]),
    coverage: () => coverageOf({ ownedSeasons: [1] }),
    store,
    acquisitionEnabled: (_mediaType: MediaType) => false,
    settings: {} as Settings,
    now: () => NOW,
  });

  const summary = (await handler(context())) as SeriesTrackingSummary;
  assert.equal(refreshed, false);
  assert.deepEqual(added, []);
  assert.equal(summary.skipped, 1);
  assert.equal(summary.note, "tv acquisition is off");
  assert.equal(summary.policies[0]?.reason, "acquisition-disabled");
});

test("a provider refresh failure is reported but existing season metadata is still planned", async () => {
  const { store, added } = storeOf();
  const handler = createSeriesTrackingHandler({
    composition: {
      refreshSeries: async () => {
        throw new Error("TMDB returned 401");
      },
    },
    policies: () => [policy()],
    metadata: () => metadata([season(1), season(2), season(3)]),
    coverage: () => coverageOf({ ownedSeasons: [1, 2] }),
    store,
    acquisitionEnabled: () => true,
    settings: {} as Settings,
    now: () => NOW,
  });

  const summary = (await handler(context())) as SeriesTrackingSummary;
  assert.equal(summary.refreshError, "TMDB returned 401");
  assert.equal(summary.created, 1);
  assert.deepEqual(added.map((item) => item.subjectId), ["tmdb:456:s3"]);
});

test("a tracked policy without provider seasons is reported as skipped", async () => {
  const { store, added } = storeOf();
  const handler = createSeriesTrackingHandler({
    composition: {
      refreshSeries: async () => ({
        dryRun: false,
        scanned: 1,
        written: 1,
        local: 0,
        online: 1,
        review: 0,
        missing: 0,
        skipped: 0,
        errors: 0,
        items: [],
      }),
    },
    policies: () => [policy()],
    metadata: () => ({
      ...metadata([]),
      details: null,
    }),
    coverage: () => coverageOf({ ownedSeasons: [] }),
    store,
    acquisitionEnabled: () => true,
    settings: {} as Settings,
    now: () => NOW,
  });

  const summary = (await handler(context())) as SeriesTrackingSummary;
  assert.deepEqual(added, []);
  assert.equal(summary.skipped, 1);
  assert.equal(summary.policies[0]?.action, "skipped");
  assert.equal(summary.policies[0]?.reason, "no-provider-seasons");
});

test("all mode scans owned seasons for missing episodes and keeps whole missing seasons as packs", async () => {
  const { store, added } = storeOf();
  const lookups: { readonly providerId: string; readonly seasonNumbers: readonly number[] }[] = [];
  const handler = createSeriesTrackingHandler({
    composition: {
      refreshSeries: async () => ({
        dryRun: false,
        scanned: 1,
        written: 1,
        local: 0,
        online: 1,
        review: 0,
        missing: 0,
        skipped: 0,
        errors: 0,
        items: [],
      }),
      episodesForSeries: async (input) => {
        lookups.push({ providerId: input.providerId, seasonNumbers: input.seasonNumbers });
        return listingOf({
          1: [
            { episodeNumber: 1, airDate: "2020-01-01" },
            { episodeNumber: 2, airDate: "2020-01-08" },
            { episodeNumber: 3, airDate: "2020-01-15" },
            { episodeNumber: 4, airDate: "2020-01-22" },
          ],
        });
      },
    },
    policies: () => [policy({ tracking: "all" })],
    metadata: () => metadata([season(1), season(2), season(3)]),
    coverage: () => coverageOf({ ownedSeasons: [1], ownedEpisodes: { 1: [1, 3] } }),
    store,
    acquisitionEnabled: () => true,
    settings: {} as Settings,
    now: () => NOW,
  });

  const summary = (await handler(context())) as SeriesTrackingSummary;
  assert.deepEqual(lookups, [{ providerId: "456", seasonNumbers: [1] }]);
  assert.equal(summary.created, 4);
  assert.equal(summary.policies[0]?.action, "synced");
  assert.deepEqual(
    summary.policies[0]?.seasons.map((entry) => entry.subjectId),
    ["tmdb:456:s2", "tmdb:456:s3"],
  );
  assert.deepEqual(
    summary.policies[0]?.episodes.map((entry) => [entry.subjectId, entry.action]),
    [
      ["tmdb:456:s1e2", "created"],
      ["tmdb:456:s1e4", "created"],
    ],
  );
  assert.deepEqual(
    added.map((item) => [item.subjectId, item.reason]),
    [
      ["tmdb:456:s2", "missing season"],
      ["tmdb:456:s3", "missing season"],
      ["tmdb:456:s1e2", "missing episode"],
      ["tmdb:456:s1e4", "missing episode"],
    ],
  );
});

test("all mode skips episode scanning for a wanted season pack and survives an episode lookup failure", async () => {
  const { store, added } = storeOf({
    existing: [
      {
        id: wantedId("tv.episode", "tmdb:456:s1"),
        domainId: "tv.episode",
        mediaType: "tv",
        subjectKind: "episode",
        subjectId: "tmdb:456:s1",
        subjectName: "The Simpsons S1",
        state: "wanted",
        reason: "forward tracking",
        createdAt: NOW,
        updatedAt: NOW,
        runId: null,
        origin: "tracking",
      },
    ],
  });
  let lookups = 0;
  const handler = createSeriesTrackingHandler({
    composition: {
      refreshSeries: async () => ({
        dryRun: false,
        scanned: 1,
        written: 1,
        local: 0,
        online: 1,
        review: 0,
        missing: 0,
        skipped: 0,
        errors: 0,
        items: [],
      }),
      episodesForSeries: async () => {
        lookups += 1;
        return { episodesBySeason: new Map(), failedSeasons: [2] };
      },
    },
    policies: () => [policy({ tracking: "all" })],
    metadata: () => metadata([season(1), season(2), season(3)]),
    coverage: () =>
      coverageOf({
        ownedSeasons: [1, 2],
        ownedEpisodes: { 1: [1, 2], 2: [1, 2] },
      }),
    store,
    acquisitionEnabled: () => true,
    settings: {} as Settings,
    now: () => NOW,
  });

  const summary = (await handler(context())) as SeriesTrackingSummary;
  assert.equal(lookups, 1);
  // Season 1 is already wanted as a pack, season 2's listing failed, so only
  // the wholly missing season 3 becomes a pack: no episode items are guessed.
  assert.deepEqual(added.map((item) => item.subjectId), ["tmdb:456:s3"]);
  assert.equal(summary.policies[0]?.episodes.length, 0);
  assert.equal(summary.created, 1);
});
