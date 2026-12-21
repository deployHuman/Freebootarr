import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-wanted-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type WantedModule = typeof import("../src/wanted/index.js");
type DecisionsModule = typeof import("../src/decisions.js");
type EventsModule = typeof import("../src/events/index.js");
type DbModule = typeof import("../src/db.js");
type MigrationsModule = typeof import("../src/migrations.js");
type MusicModule = typeof import("../src/wanted/domains/music.js");
type MusicRelease = import("../src/wanted/domains/music.js").MusicReleaseCandidate;
type TvModule = typeof import("../src/wanted/domains/tv.js");
type MovieModule = typeof import("../src/wanted/domains/movie.js");

let WantedRegistry: WantedModule["WantedRegistry"];
let WantedStore: WantedModule["WantedStore"];
let defaultRegistry: WantedModule["defaultRegistry"];
let runDiscovery: WantedModule["runDiscovery"];
let memorySource: WantedModule["memorySource"];
let createMusicDomain: MusicModule["createMusicDomain"];
let musicOwnership: MusicModule["musicOwnership"];
let createTvDomain: TvModule["createTvDomain"];
let createMovieDomain: MovieModule["createMovieDomain"];
let movieIdentify: MovieModule["movieIdentify"];
let combineValidation: WantedModule["combineValidation"];
let recordDecisions: DecisionsModule["recordDecisions"];
let queryDecisions: DecisionsModule["queryDecisions"];
let scoreComponents: DecisionsModule["scoreComponents"];
let listEvents: EventsModule["listEvents"];
let closeDb: DbModule["closeDb"];
let migrate: MigrationsModule["migrate"];

before(async () => {
  ({ migrate } = await import("../src/migrations.js"));
  migrate();
  ({
    WantedRegistry,
    WantedStore,
    defaultRegistry,
    runDiscovery,
    memorySource,
    combineValidation,
  } = await import("../src/wanted/index.js"));
  ({ createMusicDomain, musicOwnership } = await import("../src/wanted/domains/music.js"));
  ({ createTvDomain } = await import("../src/wanted/domains/tv.js"));
  ({ createMovieDomain, movieIdentify } = await import("../src/wanted/domains/movie.js"));
  ({ recordDecisions, queryDecisions, scoreComponents } = await import("../src/decisions.js"));
  ({ listEvents } = await import("../src/events/index.js"));
  ({ closeDb } = await import("../src/db.js"));
  // These cases exercise the engine, not the taste. The default map would
  // reject every fixture whose known tags match no preferred genre, so the file
  // starts with no preference at all; the taste gates have their own suite.
  const { writeSettings } = await import("../src/settings.js");
  const written = writeSettings([{ key: "preferred_genres", value: {} }], "test:wanted");
  if (!written.ok) throw new Error(JSON.stringify(written.errors));
});

after(() => {
  closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function release(overrides: Partial<MusicRelease> = {}): MusicRelease {
  return {
    releaseId: "rel-default",
    artist: "Test Artist",
    title: "Test Release",
    released: "2026-12-04",
    chart: 0,
    relevance: 0.8,
    popularity: 0.2,
    radio: 0,
    ...overrides,
  };
}

/** A release with no date; `release()` would otherwise supply one. */
function undatedRelease(overrides: Partial<MusicRelease> = {}): MusicRelease {
  const { released, ...undated } = release(overrides);
  return undated;
}

function musicRegistry(
  releases: readonly MusicRelease[],
  options: {
    ownership?: (releaseId: string) => boolean;
    truncate?: boolean;
    failWith?: string;
    id?: string;
  } = {},
): InstanceType<WantedModule["WantedRegistry"]> {
  const registry = new WantedRegistry();
  registry.register(
    createMusicDomain({
      sources: [
        memorySource(releases, {
          id: options.id ?? "memory",
          ...(options.truncate === undefined ? {} : { truncate: options.truncate }),
          ...(options.failWith === undefined ? {} : { failWith: options.failWith }),
        }),
      ],
      ...(options.ownership === undefined
        ? {}
        : { ownership: musicOwnership(options.ownership) }),
    }),
  );
  return registry;
}

function rowsFor(runId: string) {
  return queryDecisions({ runId }).slice().sort((left, right) => left.id - right.id);
}

test("the registry refuses a duplicate domain id and reports no sources as a state", () => {
  const registry = defaultRegistry();
  assert.deepEqual(
    registry.list().map((domain) => domain.id),
    ["music.release", "movie.feature", "tv.episode"],
  );
  for (const summary of registry.summaries()) {
    assert.equal(summary.hasSources, false);
    assert.equal(summary.note, "no sources configured");
    assert.equal(summary.ownership, "not wired");
  }

  assert.throws(() => registry.register(createMusicDomain()), /already registered/);
  assert.equal(registry.require("music.release").unit, "release");
  assert.equal(registry.require("movie.feature").unit, "film");
  assert.equal(registry.require("tv.episode").unit, "episode");
  assert.throws(() => registry.require("music.artist"), /not registered/);
});

test("a run with no sources returns a report that says so rather than failing", async () => {
  const report = await runDiscovery(defaultRegistry(), "movie.feature", {
    runId: "run-no-sources",
    now: "2026-12-04T12:00:00Z",
  });
  assert.equal(report.considered, 0);
  assert.equal(report.published, 0);
  assert.equal(report.note, "no sources configured");
  assert.deepEqual(report.sources, []);
  assert.deepEqual(report.errors, []);
});

test("one decision per candidate, one batch, and a failing candidate does not stop the others", async () => {
  const runId = "run-batch";
  const registry = musicRegistry([
    release({ releaseId: "rel-good-1", title: "Good One", relevance: 0.9 }),
    release({ releaseId: "rel-broken", title: "", relevance: 0.9 }),
    release({ releaseId: "rel-good-2", title: "Good Two", relevance: 0.7 }),
  ]);

  const report = await runDiscovery(registry, "music.release", {
    runId,
    now: "2026-12-04T12:00:00Z",
    floor: 0.1,
  });

  assert.equal(report.considered, 3);
  assert.equal(report.published, 2);
  assert.equal(report.rejected, 1);
  assert.equal(report.byGate.name_plausibility, 1);

  const rows = rowsFor(runId);
  assert.equal(rows.length, 3, "every candidate gets a row");
  const broken = rows.find((row) => row.subjectId === "rel-broken");
  assert.equal(broken?.outcome, "rejected");
  assert.equal(broken?.gate, "name_plausibility");
  assert.match(broken?.reasons?.[0]?.message ?? "", /missing required field: title/);

  const ids = rows.map((row) => row.id);
  assert.equal(
    Math.max(...ids) - Math.min(...ids) + 1,
    ids.length,
    "one batch inserts consecutive ids",
  );
});

test("a failing source is reported and the other source still records decisions", async () => {
  const runId = "run-source-failure";
  const registry = new WantedRegistry();
  registry.register(
    createMusicDomain({
      sources: [
        memorySource([release({ releaseId: "rel-unreachable" })], {
          id: "broken",
          failWith: "upstream is down",
        }),
        memorySource([release({ releaseId: "rel-reachable", title: "Reachable" })], {
          id: "working",
        }),
      ],
    }),
  );

  const report = await runDiscovery(registry, "music.release", {
    runId,
    now: "2026-12-04T12:00:00Z",
    floor: 0,
  });

  assert.equal(report.errors.length, 1);
  assert.equal(report.errors[0]?.source, "broken");
  assert.match(report.errors[0]?.message ?? "", /upstream is down/);
  assert.equal(report.sources.find((source) => source.id === "broken")?.error, "upstream is down");
  assert.equal(report.sources.find((source) => source.id === "working")?.considered, 1);
  assert.equal(report.published, 1);
  assert.equal(rowsFor(runId).length, 1);
});

test("tv requires a season or absolute coordinate and leaves identity validation to the TV policy", async () => {
  const runId = "run-tv-requirement";
  const registry = new WantedRegistry();
  registry.register(
    createTvDomain({
      sources: [
        memorySource([
          { seriesTitle: "Show", season: 1, episodes: [1], relevance: 0.9 },
          { seriesTitle: "Show", season: 1 },
          { seriesTitle: "Show", absolute: 5, relevance: 0.9 },
          { seriesTitle: "Show", absolute: 0, relevance: 0.9 },
          { seriesTitle: "Show" },
        ]),
      ],
    }),
  );

  const report = await runDiscovery(registry, "tv.episode", {
    runId,
    now: "2026-12-04T12:00:00Z",
    floor: 0,
  });

  assert.equal(report.considered, 5);
  assert.equal(report.published, 3);
  assert.equal(report.rejected, 2);
  assert.equal(report.byGate.name_plausibility, 1);
  assert.equal(report.byGate.identity, 1);
  const subjects = rowsFor(runId).map((row) => row.subjectId).sort();
  assert.deepEqual(subjects, [
    "show:absolute-0",
    "show:absolute-5",
    "show:s1",
    "show:s1e1",
    "unidentified:memory:4",
  ]);
  const missing = rowsFor(runId).find((row) => row.subjectId.startsWith("unidentified:"));
  assert.equal(missing?.gate, "name_plausibility");
  assert.match(missing?.reasons?.[0]?.message ?? "", /season or absolute/);
});

test("the movie domain runs with an injected source even though core ships none", async () => {
  const runId = "run-movie";
  const registry = new WantedRegistry();
  registry.register(
    createMovieDomain({
      sources: [
        memorySource([
          {
            title: "A Film",
            year: 2020,
            released: "2026-12-04T12:00:00Z",
            relevance: 0.8,
          },
        ]),
      ],
    }),
  );

  const report = await runDiscovery(registry, "movie.feature", {
    runId,
    now: "2026-12-04T12:00:00Z",
    floor: 0.1,
  });

  assert.equal(report.published, 1);
  assert.equal(report.promoted, 0, "promotion is off unless asked for");
  const [row] = rowsFor(runId);
  assert.equal(row?.subjectId, "a-film-2020");
  assert.equal(row?.subjectKind, "movie");
  assert.equal(row?.outcome, "published");
});

test("an owned candidate is rejected with already_owned and outranks the score", async () => {
  const runId = "run-owned";
  const registry = musicRegistry(
    [
      release({ releaseId: "rel-owned", title: "Owned", relevance: 0.99 }),
      release({ releaseId: "rel-fresh", title: "Fresh", relevance: 0.5 }),
    ],
    { ownership: (releaseId) => releaseId === "rel-owned" },
  );

  const report = await runDiscovery(registry, "music.release", {
    runId,
    now: "2026-12-04T12:00:00Z",
    floor: 0,
  });

  assert.equal(report.rejected, 1);
  assert.equal(report.byGate.already_owned, 1);
  const rows = rowsFor(runId);
  const owned = rows.find((row) => row.subjectId === "rel-owned");
  assert.equal(owned?.outcome, "rejected");
  assert.equal(owned?.gate, "already_owned");
  assert.match(owned?.reasons?.[0]?.message ?? "", /already owned/);
  assert.equal(rows.find((row) => row.subjectId === "rel-fresh")?.outcome, "published");
});

test("a candidate below the floor carries no gate and names the score and the floor", async () => {
  const runId = "run-floor";
  const registry = musicRegistry([
    release({ releaseId: "rel-quiet", title: "Quiet", relevance: 0.05, popularity: 0, released: "2026-12-04T12:00:00Z" }),
  ]);

  const report = await runDiscovery(registry, "music.release", {
    runId,
    now: "2026-12-04T12:00:00Z",
    floor: 0.5,
  });

  assert.equal(report.belowFloor, 1);
  assert.deepEqual(report.byGate, {});
  assert.deepEqual(report.byReason, {});
  const [row] = rowsFor(runId);
  assert.equal(row?.outcome, "below_floor");
  assert.equal(row?.gate, null);
  assert.equal(row?.reasons, null);
  assert.ok(row !== undefined);
  assert.equal(row.score, 0.45);
  assert.match(row.reason ?? "", /score 0\.45 is below the floor 0\.5/);
});

test("the per-source cap defers the lowest scorers with source_cap, deterministically", async () => {
  const releases = [
    release({ releaseId: "rel-c1", title: "C1", relevance: 0.1, released: "2026-12-04" }),
    release({ releaseId: "rel-c2", title: "C2", relevance: 0.9, released: "2026-12-04" }),
    release({ releaseId: "rel-c3", title: "C3", relevance: 0.5, released: "2026-12-04" }),
    release({ releaseId: "rel-c4", title: "C4", relevance: 0.9, released: "2026-12-04" }),
  ];

  const runOnce = async (runId: string) => {
    const registry = musicRegistry(releases);
    const report = await runDiscovery(registry, "music.release", {
      runId,
      now: "2026-12-04T12:00:00Z",
      floor: 0,
      limitPerSource: 2,
    });
    return {
      report,
      rows: rowsFor(runId).map((row) => ({
        subjectId: row.subjectId,
        outcome: row.outcome,
        gate: row.gate,
      })),
    };
  };

  const first = await runOnce("run-cap-1");
  assert.equal(first.report.considered, 4);
  assert.equal(first.report.published, 2);
  assert.equal(first.report.deferred, 2);
  assert.equal(first.report.byGate.source_cap, 2);

  const published = first.rows.filter((row) => row.outcome === "published");
  assert.deepEqual(
    published.map((row) => row.subjectId).sort(),
    ["rel-c2", "rel-c4"],
    "the highest-scoring candidates survive; the key breaks the score tie",
  );
  assert.deepEqual(
    first.rows.filter((row) => row.outcome === "deferred").map((row) => row.gate),
    ["source_cap", "source_cap"],
  );

  const second = await runOnce("run-cap-2");
  assert.deepEqual(second.rows, first.rows, "the same input produces the same cut");
});

test("a duplicate subject from two sources is deferred as superseded", async () => {
  const runId = "run-superseded";
  const registry = new WantedRegistry();
  registry.register(
    createMusicDomain({
      sources: [
        memorySource([release({ releaseId: "rel-same", title: "Same", relevance: 0.6 })], {
          id: "weaker",
        }),
        memorySource([release({ releaseId: "rel-same", title: "Same", relevance: 0.95 })], {
          id: "stronger",
        }),
      ],
    }),
  );

  const report = await runDiscovery(registry, "music.release", {
    runId,
    now: "2026-12-04T12:00:00Z",
    floor: 0,
  });

  assert.equal(report.considered, 2);
  assert.equal(report.published, 1);
  assert.equal(report.deferred, 1);
  assert.equal(report.byGate.superseded, 1);
  const rows = rowsFor(runId);
  assert.equal(rows.length, 2);
  const loser = rows.find((row) => row.outcome === "deferred");
  assert.equal(loser?.gate, "superseded");
  assert.equal(loser?.reasons?.[0]?.severity, "defer");
});

test("components are stored pre-weight and the run's weights reproduce the score", async () => {
  const runId = "run-weights";
  const weights = { chart: 2, relevance: 1, popularity: 0.5, recency: 1, radio: 0.5 };
  const registry = musicRegistry([
    release({
      releaseId: "rel-weights",
      title: "Weighted",
      chart: 0.2,
      relevance: 0.8,
      popularity: 0.4,
      radio: 0.1,
      released: "2026-12-04",
    }),
  ]);

  await runDiscovery(registry, "music.release", {
    runId,
    now: "2026-12-07T12:00:00Z",
    floor: 0,
    weights,
  });

  const [row] = rowsFor(runId);
  assert.ok(row !== undefined && row.components !== null && row.score !== null);
  assert.equal(row.components.relevance, 0.8, "the stored component is pre-weight");
  assert.equal(row.components.chart, 0.2);
  const recomputed = scoreComponents(row.components, weights);
  assert.ok(
    Math.abs(recomputed - row.score) < 1e-9,
    `recomputed ${recomputed} vs stored ${row.score}`,
  );
});

test("a source that predates the taste evidence still runs unchanged", async () => {
  const runId = "run-legacy-candidate";
  const registry = musicRegistry([
    release({
      releaseId: "rel-legacy",
      title: "Legacy",
      relevance: 0.66,
    }),
  ]);

  const report = await runDiscovery(registry, "music.release", {
    runId,
    now: "2026-12-04T12:00:00Z",
    floor: 0,
  });

  assert.equal(report.published, 1);
  assert.equal(report.rejected, 0);
  const [row] = rowsFor(runId);
  assert.equal(row?.components?.relevance, 0.66, "absence is not a rejection; the own signal is kept");
  assert.equal(row?.reasons, null);
});

test("promotion creates wanted items, is idempotent, and a repeat run does not duplicate", async () => {
  const store = new WantedStore({
    directory: path.join(stateDir, "promotion"),
    clock: () => "2026-12-04T12:00:00.000Z",
  });
  const releases = [
    release({ releaseId: "rel-promote-1", title: "First", released: "2026-12-04" }),
    release({ releaseId: "rel-promote-2", title: "Second", released: "2026-12-02" }),
    undatedRelease({ releaseId: "rel-undated", title: "Undated", relevance: 0.9 }),
  ];
  const registry = musicRegistry(releases);

  const first = await runDiscovery(registry, "music.release", {
    runId: "run-promote-1",
    now: "2026-12-04T12:00:00Z",
    floor: 0,
    promote: true,
    store,
    actor: "ui:test",
  });

  assert.equal(first.published, 3);
  assert.equal(first.promoted, 2, "a release without a date is published but not wanted");
  assert.deepEqual(
    store.list().map((item) => item.subjectId).sort(),
    ["rel-promote-1", "rel-promote-2"],
  );
  assert.deepEqual(
    store.list().map((item) => item.runId),
    ["run-promote-1", "run-promote-1"],
  );

  const second = await runDiscovery(registry, "music.release", {
    runId: "run-promote-2",
    now: "2026-12-04T12:00:00Z",
    floor: 0,
    promote: true,
    store,
    actor: "ui:test",
  });

  assert.equal(second.published, 3);
  assert.equal(second.promoted, 0, "the second run found the items already there");
  assert.equal(store.list().length, 2);
  assert.deepEqual(
    store.list().map((item) => item.runId),
    ["run-promote-1", "run-promote-1"],
    "a repeat promotion does not rewrite the originating run",
  );
  const added = listEvents({ type: "wanted.added", limit: 1000 });
  assert.ok(added.length >= 2, "both promoted items wrote an audit event");
});

test("promotion defaults to the state-dir file store when none is injected", async () => {
  const runId = "run-default-store";
  const registry = musicRegistry([
    release({ releaseId: "rel-default-store", title: "Default Store", released: "2026-12-04T12:00:00Z" }),
  ]);

  const report = await runDiscovery(registry, "music.release", {
    runId,
    now: "2026-12-04T12:00:00Z",
    floor: 0,
    promote: true,
  });

  assert.equal(report.promoted, 1);
  const store = new WantedStore();
  const item = store.list({ domainId: "music.release" }).find(
    (entry) => entry.subjectId === "rel-default-store",
  );
  assert.equal(item?.runId, runId);
});

test("the music end-to-end case: owned, quiet, good and future-dated", async () => {
  const runId = "run-music-e2e";
  const store = new WantedStore({
    directory: path.join(stateDir, "music-e2e"),
    clock: () => "2026-12-04T12:00:00.000Z",
  });
  const registry = musicRegistry(
    [
      release({
        releaseId: "rel-owned",
        artist: "Owned Artist",
        title: "Owned Release",
        released: "2026-12-04",
        relevance: 0.95,
        popularity: 0.4,
      }),
      release({
        releaseId: "rel-quiet",
        artist: "Quiet Artist",
        title: "Quiet Release",
        released: "2026-12-04T12:00:00Z",
        relevance: 0.05,
        popularity: 0,
      }),
      release({
        releaseId: "rel-good",
        artist: "Good Artist",
        title: "Good Release",
        released: "2026-12-02T12:00:00Z",
        relevance: 0.9,
        popularity: 0.5,
      }),
      release({
        releaseId: "rel-future",
        artist: "Future Artist",
        title: "Future Release",
        released: "2026-12-11T12:00:00Z",
        relevance: 0.9,
        popularity: 0.5,
      }),
    ],
    { ownership: (releaseId) => releaseId === "rel-owned" },
  );

  const report = await runDiscovery(registry, "music.release", {
    runId,
    now: "2026-12-04T12:00:00Z",
    floor: 0.5,
    promote: true,
    store,
    actor: "ui:test",
  });

  assert.equal(report.considered, 4);
  assert.equal(report.rejected, 1);
  assert.equal(report.belowFloor, 1);
  assert.equal(report.published, 2);
  assert.equal(report.deferred, 0);
  assert.equal(report.promoted, 2);
  assert.deepEqual(report.byGate, { already_owned: 1 });

  const rows = new Map(rowsFor(runId).map((row) => [row.subjectId, row]));

  const owned = rows.get("rel-owned");
  assert.equal(owned?.outcome, "rejected");
  assert.equal(owned?.gate, "already_owned");

  const quiet = rows.get("rel-quiet");
  assert.equal(quiet?.outcome, "below_floor");
  assert.equal(quiet?.gate, null);
  assert.match(quiet?.reason ?? "", /score 0\.45 is below the floor 0\.5/);

  const good = rows.get("rel-good");
  assert.equal(good?.outcome, "published");
  assert.ok(Math.abs((good?.score ?? 0) - (0.9 + 0.5 + 0.4 * (1 - 2 / 14))) < 1e-9);

  const future = rows.get("rel-future");
  assert.equal(future?.outcome, "published");
  assert.equal(future?.components?.recency, 1, "a future date is capped at 1.0");
  assert.ok(Math.abs((future?.score ?? 0) - 1.8) < 1e-9);
  assert.ok((future?.score ?? 0) < 2, "the unclamped 1.5 recency would score above 1.8");

  assert.deepEqual(
    store.list().map((item) => item.subjectId).sort(),
    ["rel-future", "rel-good"],
  );
  for (const item of store.list()) {
    assert.equal(item.state, "wanted");
    assert.equal(item.runId, runId);
    assert.equal(item.domainId, "music.release");
    assert.equal(item.subjectKind, "release");
  }
});

test("recordDecisions still validates the batch atomically", () => {
  const before = queryDecisions({ runId: "run-atomic-wanted" }).length;
  assert.throws(() =>
    recordDecisions([
      {
        mediaType: "music",
        subjectKind: "release",
        subjectId: "atomic-good",
        action: "search",
        outcome: "published",
        runId: "run-atomic-wanted",
      },
      {
        mediaType: "music",
        subjectKind: "release",
        subjectId: "atomic-bad",
        action: "search",
        outcome: "rejected",
        runId: "run-atomic-wanted",
      },
    ]),
  );
  assert.equal(queryDecisions({ runId: "run-atomic-wanted" }).length, before);
});

test("subject policy excludes never and owned and lets future and all through", async () => {
  const runId = "run-policy";
  const store = new WantedStore({
    directory: path.join(stateDir, "policy"),
    clock: () => "2026-12-04T12:00:00.000Z",
  });
  const registry = musicRegistry([
    release({ releaseId: "rel-never", title: "Never", relevance: 0.9 }),
    release({ releaseId: "rel-owned", title: "Owned", relevance: 0.9 }),
    release({ releaseId: "rel-future", title: "Future", relevance: 0.9 }),
    release({ releaseId: "rel-all", title: "All", relevance: 0.9 }),
  ]);
  const policies: Record<string, { tracking: "never" | "owned" | "future" | "all"; favourite: boolean; priority: number }> = {
    "rel-never": { tracking: "never", favourite: false, priority: 0 },
    "rel-owned": { tracking: "owned", favourite: false, priority: 0 },
    "rel-future": { tracking: "future", favourite: false, priority: 0 },
    "rel-all": { tracking: "all", favourite: false, priority: 0 },
  };

  const report = await runDiscovery(registry, "music.release", {
    runId,
    now: "2026-12-04T12:00:00Z",
    floor: 0,
    promote: true,
    store,
    actor: "ui:test",
    policyFor: { forSubject: ({ subjectId }) => policies[subjectId] ?? null },
  });

  assert.equal(report.published, 2);
  assert.equal(report.rejected, 2);
  assert.equal(report.byGate.blocked_subject, 2);
  assert.equal(report.promoted, 2);
  assert.deepEqual(
    store.list().map((item) => item.subjectId).sort(),
    ["rel-all", "rel-future"],
  );
  const rows = new Map(rowsFor(runId).map((row) => [row.subjectId, row]));
  assert.match(rows.get("rel-never")?.reasons?.[0]?.message ?? "", /marked never/);
  assert.match(rows.get("rel-owned")?.reasons?.[0]?.message ?? "", /marked owned/);
  assert.equal(rows.get("rel-never")?.reasons?.[0]?.source, "wanted:policy");
});

test("policy priority breaks an equal-score tie at the source cap", async () => {
  const runId = "run-policy-tie";
  const registry = musicRegistry([
    release({ releaseId: "rel-low", title: "Low", relevance: 0.9 }),
    release({ releaseId: "rel-high", title: "High", relevance: 0.9 }),
  ]);

  const report = await runDiscovery(registry, "music.release", {
    runId,
    now: "2026-12-04T12:00:00Z",
    floor: 0,
    limitPerSource: 1,
    policyFor: {
      forSubject: ({ subjectId }) =>
        subjectId === "rel-high"
          ? { tracking: "all", favourite: true, priority: 5 }
          : { tracking: "all", favourite: false, priority: 0 },
    },
  });

  assert.equal(report.published, 1);
  const rows = rowsFor(runId);
  const kept = rows.find((row) => row.outcome === "published");
  const deferred = rows.find((row) => row.outcome === "deferred");
  assert.equal(kept?.subjectId, "rel-high");
  assert.equal(deferred?.subjectId, "rel-low");
  assert.equal(deferred?.gate, "source_cap");
});

test("a discovery run can be scoped by subject ids or series prefixes", async () => {
  const registry = new WantedRegistry().register(
    createMovieDomain({
      sources: [
        memorySource<import("../src/wanted/domains/movie.js").MovieFeatureCandidate>(
          [
            { subjectId: "tmdb:603", title: "The Matrix", year: 1999, relevance: 0.9 },
            { subjectId: "tmdb:604", title: "Reloaded", year: 2003, relevance: 0.9 },
          ],
          { id: "fixture", label: "Fixture" },
        ),
      ],
      ownership: { owned: async () => false },
    }),
  );

  const exact = await runDiscovery(registry, "movie.feature", {
    runId: "run-filter-exact",
    now: "2026-12-04T12:00:00Z",
    floor: 0,
    subjectIds: ["tmdb:604"],
  });
  assert.equal(exact.considered, 1);
  const rows = rowsFor("run-filter-exact");
  assert.deepEqual(rows.map((row) => row.subjectId), ["tmdb:604"]);

  const tvRegistry = new WantedRegistry().register(
    createTvDomain({
      sources: [
        memorySource<import("../src/wanted/domains/tv.js").TvEpisodeCandidate>(
          [
            { seriesId: "tvdb:81189", seriesTitle: "Breaking Bad", season: 1, episodes: [1], relevance: 0.9 },
            { seriesId: "tvdb:99999", seriesTitle: "Other", season: 1, episodes: [1], relevance: 0.9 },
          ],
          { id: "fixture", label: "Fixture" },
        ),
      ],
      ownership: { owned: async () => false },
    }),
  );
  const prefix = await runDiscovery(tvRegistry, "tv.episode", {
    runId: "run-filter-prefix",
    now: "2026-12-04T12:00:00Z",
    floor: 0,
    subjectPrefixes: ["tvdb:81189:"],
  });
  assert.equal(prefix.considered, 1);
  assert.deepEqual(
    rowsFor("run-filter-prefix").map((row) => row.subjectId),
    ["tvdb:81189:s1e1"],
  );
});

test("a wanted cap admits the best survivors, reports held, and stops before fetching when full", async () => {
  const store = new WantedStore({
    file: path.join(stateDir, "wanted", "engine-caps.json"),
    clock: () => "2026-12-04T12:00:00Z",
    limitsFor: () => ({ maxPerDay: 2, maxTotal: 10 }),
  });
  const registry = musicRegistry([
    release({ releaseId: "rel-cap-high", title: "High", relevance: 0.9 }),
    release({ releaseId: "rel-cap-mid", title: "Mid", relevance: 0.5 }),
    release({ releaseId: "rel-cap-low", title: "Low", relevance: 0.1 }),
  ]);
  const report = await runDiscovery(registry, "music.release", {
    runId: "run-cap",
    now: "2026-12-04T12:00:00Z",
    floor: 0,
    promote: true,
    store,
    weights: { chart: 0, relevance: 1, popularity: 0, recency: 0, radio: 0 },
  });
  assert.equal(report.promoted, 2);
  assert.equal(report.held, 1);
  assert.deepEqual(
    store.list().map((item) => item.subjectId).sort(),
    ["rel-cap-high", "rel-cap-mid"],
    "the two highest-scoring survivors fill the cap",
  );
  const heldEvent = listEvents({ type: "wanted.cap.held", runId: "run-cap", limit: 10 })[0];
  assert.ok(heldEvent, "the held count is an audit event");
  assert.equal(heldEvent.payload.held, 1);
  assert.deepEqual(heldEvent.payload.byCap, { daily: 1, total: 0 });

  const full = new WantedStore({
    file: path.join(stateDir, "wanted", "engine-full.json"),
    clock: () => "2026-12-04T12:00:00Z",
    limitsFor: () => ({ maxPerDay: 0, maxTotal: 1 }),
  });
  full.add(
    {
      domainId: "music.release",
      mediaType: "music",
      subjectKind: "release",
      subjectId: "rel-existing",
      subjectName: "Existing",
      at: "2026-12-04T12:00:00Z",
    },
    "test",
  );
  let fetched = 0;
  const spy = {
    id: "spy",
    label: "Spy",
    async fetch() {
      fetched += 1;
      return [release({ releaseId: "rel-new" })];
    },
  };
  const fullRegistry = new WantedRegistry().register(createMusicDomain({ sources: [spy] }));
  const stopped = await runDiscovery(fullRegistry, "music.release", {
    runId: "run-cap-full",
    now: "2026-12-04T12:00:00Z",
    floor: 0,
    promote: true,
    store: full,
  });
  assert.equal(fetched, 0, "a full cap does not fetch sources");
  assert.equal(stopped.considered, 0);
  assert.equal(stopped.promoted, 0);
  assert.match(stopped.note ?? "", /wanted total cap reached/);
  assert.equal(rowsFor("run-cap-full").length, 0);
});

test("movieIdentify composes a provider-prefixed subject and keeps a bare id unguessable", () => {
  const composed = movieIdentify({
    provider: "tmdb",
    providerId: "603",
    title: "The Matrix",
    year: 1999,
  });
  assert.equal(composed.subjectId, "tmdb:603");
  const bare = movieIdentify({
    subjectId: "603",
    title: "The Matrix",
    year: 1999,
  });
  assert.equal(bare.subjectId, "603");
  const slug = movieIdentify({ title: "The Matrix", year: 1999 });
  assert.equal(slug.subjectId, "the-matrix-1999");
});

test("discovery promotes at most the per-run cap and the next run adds the remainder", async () => {
  const store = new WantedStore({
    file: path.join(stateDir, "wanted", "engine-per-run.json"),
    clock: () => "2026-12-04T12:00:00Z",
  });
  const releases = Array.from({ length: 7 }, (_, index) =>
    release({
      releaseId: `rel-per-run-${index}`,
      title: `Per Run ${index}`,
      relevance: 0.9 - index * 0.05,
      released: "2026-12-04",
    }),
  );
  const registry = musicRegistry(releases);
  const { effectiveSettings } = await import("../src/settings.js");
  assert.equal(effectiveSettings().media.music.wanted.max_per_run, 5);
  const settings = effectiveSettings();

  const first = await runDiscovery(registry, "music.release", {
    runId: "run-per-run-1",
    now: "2026-12-04T12:00:00Z",
    floor: 0,
    promote: true,
    store,
    settings,
    weights: { chart: 0, relevance: 1, popularity: 0, recency: 0, radio: 0 },
  });
  assert.equal(first.promoted, 5, "the default per-run cap is five");
  assert.equal(first.held, 2);
  assert.equal(store.list().length, 5);
  const heldEvent = listEvents({ type: "wanted.cap.held", runId: "run-per-run-1", limit: 10 })[0];
  assert.ok(heldEvent);
  assert.equal(heldEvent.payload.held, 2);
  assert.deepEqual(heldEvent.payload.byCap, { daily: 0, total: 0, run: 2 });

  const second = await runDiscovery(registry, "music.release", {
    runId: "run-per-run-2",
    now: "2026-12-04T16:00:00Z",
    floor: 0,
    promote: true,
    store,
    settings,
    weights: { chart: 0, relevance: 1, popularity: 0, recency: 0, radio: 0 },
  });
  assert.equal(second.promoted, 2, "existing wanted items do not consume the next run's allowance");
  assert.equal(second.held, 0);
  assert.equal(store.list().length, 7);
  assert.deepEqual(
    store.list().map((item) => item.subjectId).sort(),
    releases.map((entry) => entry.releaseId).sort(),
  );
});

test("a rejecting quality gate wins over a deferred policy validation", () => {
  const merged = combineValidation(
    {
      outcome: "deferred",
      gate: "delay_not_elapsed",
      reasons: [{ code: "delay_not_elapsed", severity: "defer", message: "wait", source: "test:policy" }],
    },
    [
      {
        code: "quality_not_allowed",
        severity: "reject",
        message: "below floor",
        source: "quality_gate",
      },
    ],
  );
  assert.equal(merged.outcome, "rejected");
  assert.equal(merged.gate, "quality_not_allowed");
  assert.equal(merged.reasons.length, 2);
});
