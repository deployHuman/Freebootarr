import { test } from "node:test";
import assert from "node:assert/strict";

import {
  IndexerError,
  indexerCapabilities,
  release,
  type DownloadPayload,
  type Indexer,
  type IndexerCapabilities,
  type IndexerSearchOptions,
  type Release,
  type SearchRequest,
} from "../src/indexers/index.js";
import { NOOP_LOGGER } from "../src/logs/root.js";
import {
  planIndexers,
  planSiteTiers,
  searchTiers,
  SEARCH_SKIP_REASONS,
  SEARCH_TIER_STATUS,
  type SearchClock,
} from "../src/search/index.js";
import { DEFAULTS, type Settings } from "../src/settings/specs.js";

function defaults(): Settings {
  return structuredClone(DEFAULTS);
}

function makeRelease(guid: string): Release {
  return release({
    id: guid,
    title: `Release ${guid}`,
    sizeBytes: 1_000,
    publishedAt: "2026-12-01T00:00:00.000Z",
    categories: [100],
    indexerCategories: ["Movies"],
    downloadUrl: `https://indexer.invalid/dl/${guid}`,
    infoUrl: null,
    guid,
    protocol: "torrent",
    seeders: 10,
    peers: null,
    magnetUri: null,
    infoHash: null,
  });
}

class FakeIndexer implements Indexer {
  readonly protocol = "torrent" as const;
  readonly privacy = "public" as const;
  calls = 0;
  readonly id: string;
  readonly name: string;
  private readonly answer: () => Promise<readonly Release[]>;

  constructor(
    id: string,
    name: string,
    answer: () => Promise<readonly Release[]>,
  ) {
    this.id = id;
    this.name = name;
    this.answer = answer;
  }

  capabilities(): Promise<IndexerCapabilities> {
    return Promise.resolve(
      indexerCapabilities({
        modes: { search: true, tv: true, movie: true, music: true },
        parameters: ["q"],
        limits: { max: 100, default: 50 },
        categories: [100],
      }),
    );
  }

  search(_request: SearchRequest, _options?: IndexerSearchOptions): Promise<readonly Release[]> {
    this.calls += 1;
    return this.answer();
  }

  resolve(): Promise<DownloadPayload> {
    return Promise.reject(new Error("unused in tier tests"));
  }

  test(): Promise<void> {
    return Promise.resolve();
  }
}

function serving(id: string, releases: readonly Release[] = []): FakeIndexer {
  return new FakeIndexer(id, id.toUpperCase(), () => Promise.resolve(releases));
}

interface FakeTimer {
  readonly at: number;
  readonly callback: () => void;
}

function fakeClock(): SearchClock & { advance(ms: number): void } {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, FakeTimer>();
  return {
    now: () => now,
    setTimeout(callback: () => void, ms: number): unknown {
      const id = nextId;
      nextId += 1;
      timers.set(id, { at: now + ms, callback });
      return id;
    },
    clearTimeout(handle: unknown): void {
      timers.delete(handle as number);
    },
    advance(ms: number): void {
      now += ms;
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= now)
        .sort((left, right) => left[1].at - right[1].at || left[0] - right[0]);
      for (const [id, timer] of due) {
        timers.delete(id);
        timer.callback();
      }
    },
  };
}

function frozenClock(): SearchClock {
  return { now: () => 0, setTimeout: () => 0, clearTimeout: () => undefined };
}

const SEARCH_OPTIONS = { logger: NOOP_LOGGER, clock: frozenClock() };

test("a text search and a typed search without tiers each keep one implicit tier", () => {
  const sites = [serving("a"), serving("b")];
  const settings = defaults();

  const text = planSiteTiers(sites, null, settings);
  assert.equal(text.configured, false);
  assert.equal(text.setting, null);
  assert.equal(text.mediaType, null);
  assert.deepEqual(text.tiers.map((tier) => tier.indexers.map((indexer) => indexer.id)), [["a", "b"]]);
  assert.deepEqual(text.excluded, []);
  assert.deepEqual(text.unmatched, []);

  const movie = planSiteTiers(sites, "movie", settings);
  assert.equal(movie.configured, false);
  assert.equal(movie.setting, "media.movie.indexers.tiers");
  assert.deepEqual(movie.tiers.map((tier) => tier.indexers.map((indexer) => indexer.id)), [["a", "b"]]);
  assert.deepEqual(movie.excluded, []);
});

test("configured tiers keep their order and report excluded and unmatched ids", () => {
  const a = serving("a");
  const b = serving("b");
  const c = serving("c");
  const settings = defaults();
  settings.media.movie.indexers.tiers = [["b"], ["a", "missing"]];

  const plan = planSiteTiers([a, b, c], "movie", settings, ["a", "b", "c", "offline"]);
  assert.equal(plan.configured, true);
  assert.equal(plan.setting, "media.movie.indexers.tiers");
  assert.deepEqual(
    plan.tiers.map((tier) => ({
      tier: tier.tier,
      siteIds: tier.siteIds,
      indexers: tier.indexers.map((indexer) => indexer.id),
    })),
    [
      { tier: 1, siteIds: ["b"], indexers: ["b"] },
      { tier: 2, siteIds: ["a", "missing"], indexers: ["a"] },
    ],
  );
  assert.deepEqual(plan.unmatched, ["missing"]);
  assert.deepEqual(plan.excluded, [
    {
      indexerId: "c",
      indexerName: "C",
      reason: SEARCH_SKIP_REASONS.notInTiers,
      setting: "media.movie.indexers.tiers",
      tier: null,
    },
  ]);
  assert.deepEqual(
    planIndexers(plan).map((indexer) => indexer.id),
    ["b", "a"],
  );

  const known = planSiteTiers([a, b, c], "movie", {
    ...settings,
    media: {
      ...settings.media,
      movie: { ...settings.media.movie, indexers: { ...settings.media.movie.indexers, tiers: [["offline"]] } },
    },
  }, ["a", "b", "c", "offline"]);
  assert.deepEqual(known.unmatched, [], "a known but unbuildable site is not a typo");
});

test("the first tier with candidates wins and lower tiers are reported as not reached", async () => {
  const a = serving("a", [makeRelease("a1")]);
  const b = serving("b", [makeRelease("b1")]);
  const c = serving("c", [makeRelease("c1")]);
  const settings = defaults();
  settings.media.movie.indexers.tiers = [["a"], ["b"], ["c"]];

  const result = await searchTiers(
    [a, b, c],
    { kind: "movie", query: "film" },
    { ...SEARCH_OPTIONS, settings },
  );

  assert.deepEqual(result.candidates.map((candidate) => candidate.release.guid), ["a1"]);
  assert.equal(a.calls, 1);
  assert.equal(b.calls, 0);
  assert.equal(c.calls, 0);
  assert.equal(result.outcomes.length, 1);
  assert.equal(result.outcomes[0]?.tier, 1);
  assert.deepEqual(result.routing.mediaType, "movie");
  assert.equal(result.routing.configured, true);
  assert.deepEqual(
    result.routing.tiers.map((tier) => ({
      tier: tier.tier,
      status: tier.status,
      candidateCount: tier.candidateCount,
      answeredByTier: tier.answeredByTier,
    })),
    [
      { tier: 1, status: SEARCH_TIER_STATUS.answered, candidateCount: 1, answeredByTier: 1 },
      { tier: 2, status: SEARCH_TIER_STATUS.notReached, candidateCount: 0, answeredByTier: 1 },
      { tier: 3, status: SEARCH_TIER_STATUS.notReached, candidateCount: 0, answeredByTier: 1 },
    ],
  );
  assert.deepEqual(
    result.routing.skipped.map((site) => ({ id: site.indexerId, reason: site.reason, tier: site.tier })),
    [
      { id: "b", reason: SEARCH_SKIP_REASONS.laterTierNotReached, tier: 2 },
      { id: "c", reason: SEARCH_SKIP_REASONS.laterTierNotReached, tier: 3 },
    ],
  );
});

test("an empty or failing tier falls through to the next tier", async () => {
  const empty = serving("a", []);
  const failing = new FakeIndexer("b", "B", () =>
    Promise.reject(new IndexerError("unavailable", "down")),
  );
  const winner = serving("c", [makeRelease("c1")]);
  const settings = defaults();
  settings.media.movie.indexers.tiers = [["a"], ["b"], ["c"]];

  const result = await searchTiers(
    [empty, failing, winner],
    { kind: "movie", query: "film" },
    { ...SEARCH_OPTIONS, settings },
  );

  assert.deepEqual(result.candidates.map((candidate) => candidate.release.guid), ["c1"]);
  assert.deepEqual(
    result.outcomes.map((outcome) => ({ id: outcome.indexerId, tier: outcome.tier, status: outcome.status })),
    [
      { id: "a", tier: 1, status: "ok" },
      { id: "b", tier: 2, status: "failed" },
      { id: "c", tier: 3, status: "ok" },
    ],
  );
  assert.deepEqual(
    result.routing.tiers.map((tier) => [tier.tier, tier.status, tier.answeredByTier]),
    [
      [1, SEARCH_TIER_STATUS.empty, null],
      [2, SEARCH_TIER_STATUS.empty, null],
      [3, SEARCH_TIER_STATUS.answered, 3],
    ],
  );
});

test("all empty tiers are all queried, and sites outside the tiers are skipped", async () => {
  const a = serving("a");
  const b = serving("b");
  const outside = serving("outside");
  const settings = defaults();
  settings.media.tv.indexers.tiers = [["b"], ["a"]];

  const result = await searchTiers(
    [a, b, outside],
    { kind: "tv", query: "show" },
    { ...SEARCH_OPTIONS, settings },
  );

  assert.deepEqual(result.candidates, []);
  assert.equal(a.calls, 1);
  assert.equal(b.calls, 1);
  assert.equal(outside.calls, 0);
  assert.deepEqual(
    result.routing.tiers.map((tier) => [tier.tier, tier.status]),
    [
      [1, SEARCH_TIER_STATUS.empty],
      [2, SEARCH_TIER_STATUS.empty],
    ],
  );
  assert.deepEqual(result.routing.skipped, [
    {
      indexerId: "outside",
      indexerName: "OUTSIDE",
      reason: SEARCH_SKIP_REASONS.notInTiers,
      setting: "media.tv.indexers.tiers",
      tier: null,
    },
  ]);
});

test("tiers share one deadline so a spend in tier one shortens tier two", async () => {
  const clock = fakeClock();
  const slowTierOne = new FakeIndexer("a", "A", async () => {
    clock.advance(60);
    return [];
  });
  const slowTierTwo = new FakeIndexer("b", "B", async () => {
    clock.advance(40);
    return [];
  });
  const settings = defaults();
  settings.media.movie.indexers.tiers = [["a"], ["b"]];

  const result = await searchTiers(
    [slowTierOne, slowTierTwo],
    { kind: "movie", query: "film" },
    {
      logger: NOOP_LOGGER,
      clock,
      deadlineMs: 100,
      perIndexerTimeoutMs: 1_000,
      settings,
    },
  );

  assert.equal(slowTierOne.calls, 1);
  assert.equal(slowTierTwo.calls, 1);
  assert.equal(result.deadlineExceeded, true);
  assert.deepEqual(
    result.routing.tiers.map((tier) => [tier.tier, tier.status]),
    [
      [1, SEARCH_TIER_STATUS.empty],
      [2, SEARCH_TIER_STATUS.deadline],
    ],
  );
  assert.equal(result.outcomes.at(-1)?.tier, 2);
  assert.equal(result.outcomes.at(-1)?.status, "timeout");
});

test("a tier naming only unknown sites asks nobody and is still reported", async () => {
  const a = serving("a");
  const settings = defaults();
  settings.media.movie.indexers.tiers = [["missing"]];

  const result = await searchTiers(
    [a],
    { kind: "movie", query: "film" },
    { ...SEARCH_OPTIONS, settings },
  );

  assert.equal(a.calls, 0);
  assert.deepEqual(result.candidates, []);
  assert.deepEqual(result.outcomes, []);
  assert.deepEqual(result.routing.tiers, [
    {
      tier: 1,
      status: SEARCH_TIER_STATUS.empty,
      indexerIds: ["missing"],
      candidateCount: 0,
      answeredByTier: null,
    },
  ]);
  assert.deepEqual(result.routing.unmatched, ["missing"]);
  assert.deepEqual(
    result.routing.skipped.map((site) => [site.indexerId, site.reason]),
    [["a", SEARCH_SKIP_REASONS.notInTiers]],
  );
});
