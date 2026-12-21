/**
 * The run obeys the taste.
 *
 * These cases drive `runDiscovery` over settings that were written through the
 * real store, so the gates and the relevance scorer are exercised against the
 * same `tasteView` the Taste page renders — not a hand-built taste object.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CandidateSource, DiscoveryContext } from "../src/wanted/types.js";
import type { SettingUpdate } from "../src/settings.js";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-wanted-taste-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type WantedModule = typeof import("../src/wanted/index.js");
type MusicModule = typeof import("../src/wanted/domains/music.js");
type MusicRelease = import("../src/wanted/domains/music.js").MusicReleaseCandidate;
type DecisionsModule = typeof import("../src/decisions.js");
type SettingsModule = typeof import("../src/settings.js");
type TasteModule = typeof import("../src/taste/index.js");
type DbModule = typeof import("../src/db.js");
type MigrationsModule = typeof import("../src/migrations.js");

let runDiscovery: WantedModule["runDiscovery"];
let memorySource: WantedModule["memorySource"];
let WantedRegistry: WantedModule["WantedRegistry"];
let createMusicDomain: MusicModule["createMusicDomain"];
let writeSettings: SettingsModule["writeSettings"];
let listTasteArtists: TasteModule["listTasteArtists"];
let saveTasteArtist: TasteModule["saveTasteArtist"];
let removeTasteArtist: TasteModule["removeTasteArtist"];
let queryDecisions: DecisionsModule["queryDecisions"];
let scoreComponents: DecisionsModule["scoreComponents"];
let closeDb: DbModule["closeDb"];
let migrate: MigrationsModule["migrate"];

const BLOCKED_ARTIST = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const SEED_ARTIST = "11111111-2222-3333-4444-555555555555";

before(async () => {
  ({ migrate } = await import("../src/migrations.js"));
  migrate();
  ({ WantedRegistry, runDiscovery, memorySource } = await import("../src/wanted/index.js"));
  ({ createMusicDomain } = await import("../src/wanted/domains/music.js"));
  ({ writeSettings } = await import("../src/settings.js"));
  ({ listTasteArtists, saveTasteArtist, removeTasteArtist } = await import("../src/taste/index.js"));
  ({ queryDecisions, scoreComponents } = await import("../src/decisions.js"));
  ({ closeDb } = await import("../src/db.js"));
});

after(() => {
  closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function write(updates: SettingUpdate[]): void {
  const result = writeSettings(updates, "test:wanted-taste");
  assert.equal(result.ok, true, result.ok ? "" : JSON.stringify(result.errors));
}

/** Each case starts from an empty taste, so one case cannot leak into the next. */
function resetTaste(): void {
  write([
    { key: "preferred_genres", value: {} },
    { key: "extra_genres", value: [] },
    { key: "exclude_genres", value: [] },
    { key: "genre_top_n", value: 40 },
  ]);
  for (const artist of listTasteArtists()) {
    removeTasteArtist(artist.role, artist.mbid, "test:wanted-taste");
  }
}

function release(overrides: Partial<MusicRelease> = {}): MusicRelease {
  return {
    releaseId: "rel-default",
    artist: "Test Artist",
    title: "Test Release",
    released: "2026-12-04",
    chart: 0,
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

function musicRegistry(releases: readonly MusicRelease[]): InstanceType<WantedModule["WantedRegistry"]> {
  const registry = new WantedRegistry();
  registry.register(
    createMusicDomain({ sources: [memorySource(releases, { id: "memory" })] }),
  );
  return registry;
}

function rowsFor(runId: string) {
  return queryDecisions({ runId }).slice().sort((left, right) => left.id - right.id);
}

test("a blocked artist id is rejected with blocked_subject and recorded", async () => {
  resetTaste();
  assert.equal(
    saveTasteArtist(
      { role: "blocked", mbid: BLOCKED_ARTIST, name: "Blocked Artist" },
      "test:wanted-taste",
    ).ok,
    true,
  );

  const runId = "run-taste-blocked";
  const registry = musicRegistry([
    release({
      releaseId: "rel-blocked",
      title: "Blocked Release",
      artist: "Blocked Artist",
      // The stored id is canonical; a provider may return it in another case.
      artistId: BLOCKED_ARTIST.toUpperCase(),
      relevance: 0.99,
    }),
  ]);

  const report = await runDiscovery(registry, "music.release", {
    runId,
    now: "2026-12-04T12:00:00Z",
    floor: 0,
  });

  assert.equal(report.rejected, 1);
  assert.equal(report.byGate.blocked_subject, 1);

  const [row] = rowsFor(runId);
  assert.equal(row?.outcome, "rejected");
  assert.equal(row?.gate, "blocked_subject");
  assert.equal(row?.reasons?.[0]?.code, "blocked_subject");
  assert.match(row?.reasons?.[0]?.message ?? "", /Blocked Artist/);
});

test("a release whose every genre is excluded is rejected with genre_relevance", async () => {
  resetTaste();
  write([
    { key: "preferred_genres", value: { "doom metal": 3 } },
    { key: "exclude_genres", value: ["doom metal"] },
  ]);

  const runId = "run-taste-excluded";
  const registry = musicRegistry([
    release({
      releaseId: "rel-excluded",
      title: "Excluded Release",
      // Non-canonical spelling still compares as the same genre.
      genres: ["Doom Metal"],
      relevance: 0.9,
    }),
  ]);

  const report = await runDiscovery(registry, "music.release", {
    runId,
    now: "2026-12-04T12:00:00Z",
    floor: 0,
  });

  assert.equal(report.rejected, 1);
  assert.equal(report.byGate.genre_relevance, 1);

  const [row] = rowsFor(runId);
  assert.equal(row?.outcome, "rejected");
  assert.equal(row?.gate, "genre_relevance");
  assert.match(row?.reasons?.[0]?.message ?? "", /every genre.*doom metal/);
});

test("one active genre among excluded ones survives and relevance reflects the active weight", async () => {
  resetTaste();
  write([
    { key: "preferred_genres", value: { metal: 2, ambient: 4 } },
    { key: "exclude_genres", value: ["doom metal"] },
  ]);

  const runId = "run-taste-partial";
  const registry = musicRegistry([
    release({
      releaseId: "rel-active-genre",
      title: "Active Genre",
      genres: ["doom metal", "Metal"],
    }),
  ]);

  const report = await runDiscovery(registry, "music.release", {
    runId,
    now: "2026-12-04T12:00:00Z",
    floor: 0,
  });

  assert.equal(report.published, 1);
  const [row] = rowsFor(runId);
  assert.equal(row?.outcome, "published");
  assert.equal(row?.gate, null);
  // metal weighs 2 against the largest active weight 4; the excluded genre is 0.
  assert.equal(row?.components?.relevance, 0.5);
});

test("a subgenre earns the generic genre weight, by substring", async () => {
  resetTaste();
  write([{ key: "preferred_genres", value: { metal: 4 } }]);

  const runId = "run-taste-subgenre";
  const registry = musicRegistry([
    release({
      releaseId: "rel-symphonic",
      title: "Symphonic",
      genres: ["symphonic metal"],
    }),
  ]);

  await runDiscovery(registry, "music.release", {
    runId,
    now: "2026-12-04T12:00:00Z",
    floor: 0,
  });

  const [row] = rowsFor(runId);
  // "metal" is a stem: it must cover "symphonic metal", which the Overture
  // taste relied on, without an exact-entry for every subgenre.
  assert.equal(row?.components?.relevance, 1);
});

test("a coarse chart family tag matches a specific gain at family confidence", async () => {
  resetTaste();
  write([{ key: "preferred_genres", value: { "power metal": 4 } }]);

  const runId = "run-taste-family";
  const registry = musicRegistry([
    // A chart label says "Metal", not "power metal": the gains must still
    // match, at half strength, and the gate must not reject it as no match.
    release({
      releaseId: "rel-chart-metal",
      title: "Chart Metal",
      artistId: SEED_ARTIST,
      genres: ["Metal"],
    }),
    release({
      releaseId: "rel-precise-tag",
      title: "Precise Tag",
      artistId: SEED_ARTIST,
      genres: ["power metal"],
    }),
  ]);

  const report = await runDiscovery(registry, "music.release", {
    runId,
    now: "2026-12-04T12:00:00Z",
    floor: 0,
  });

  assert.equal(report.published, 2);
  const rows = new Map(rowsFor(runId).map((row) => [row.subjectId, row]));
  const family = rows.get("rel-chart-metal");
  const precise = rows.get("rel-precise-tag");
  assert.equal(family?.components?.relevance, 0.5);
  assert.equal(precise?.components?.relevance, 1);
  assert.match(
    family?.reason ?? "",
    /^Matched your taste for power metal \(4×\) through the Metal family\./,
  );
  assert.match(precise?.reason ?? "", /^Matched your taste for power metal \(4×\)\./);
});

test("an extra genre counts at weight 1.0 while an unmatched genre is rejected", async () => {
  resetTaste();
  write([
    { key: "preferred_genres", value: { metal: 4 } },
    { key: "extra_genres", value: ["ambient"] },
  ]);

  const runId = "run-taste-extra";
  const registry = musicRegistry([
    release({ releaseId: "rel-extra-genre", title: "Extra Genre", genres: ["ambient"] }),
    release({ releaseId: "rel-zero", title: "Zero", artistId: SEED_ARTIST, genres: ["polka"] }),
  ]);

  await runDiscovery(registry, "music.release", {
    runId,
    now: "2026-12-04T12:00:00Z",
    floor: 0,
  });

  const rows = new Map(rowsFor(runId).map((row) => [row.subjectId, row]));
  const extra = rows.get("rel-extra-genre");
  const zero = rows.get("rel-zero");
  // The extra carries weight 1.0 against the largest active weight 4.
  assert.equal(extra?.outcome, "published");
  assert.equal(extra?.components?.relevance, 0.25);
  // A genre outside the taste is the deployed genre_relevance rejection.
  assert.equal(zero?.outcome, "rejected");
  assert.equal(zero?.gate, "genre_relevance");
});

test("known tags that match nothing are rejected; missing tags score on other signals", async () => {
  resetTaste();
  write([{ key: "preferred_genres", value: { metal: 4 } }]);

  const runId = "run-taste-no-genres";
  const registry = musicRegistry([
    release({ releaseId: "rel-no-genres", title: "No Genres", artistId: SEED_ARTIST, relevance: 0.42 }),
    release({
      releaseId: "rel-unknown-genre",
      title: "Unknown Genre",
      artistId: SEED_ARTIST,
      genres: ["unlisted style"],
      relevance: 0.42,
    }),
    release({
      releaseId: "rel-charted-no-genres",
      title: "Charted",
      artistId: SEED_ARTIST,
      chart: 0.8,
      relevance: 0.42,
    }),
  ]);

  const report = await runDiscovery(registry, "music.release", {
    runId,
    now: "2026-12-04T12:00:00Z",
    floor: 0,
  });

  const rows = new Map(rowsFor(runId).map((row) => [row.subjectId, row]));
  const missing = rows.get("rel-no-genres");
  const unknown = rows.get("rel-unknown-genre");
  const charted = rows.get("rel-charted-no-genres");

  // Tag evidence is a bonus, not a prerequisite: a release without tags is
  // scored on its own signals instead of rejected for the provider's silence.
  assert.equal(missing?.outcome, "published");
  assert.equal(missing?.gate, null);
  assert.equal(missing?.components?.relevance, 0.42);
  // Tags that are known and match nothing still fail the taste.
  assert.equal(unknown?.outcome, "rejected");
  assert.equal(unknown?.gate, "genre_relevance");
  // A ranked chart is its own justification.
  assert.equal(charted?.outcome, "published");
  assert.equal(charted?.components?.relevance, 0.42);
  assert.equal(report.published, 2);
  assert.equal(report.rejected, 1);
});

test("the source receives the taste lists and a seed does not bypass the floor", async () => {
  resetTaste();
  write([
    { key: "extra_genres", value: ["ambient"] },
    { key: "genre_top_n", value: 7 },
  ]);
  assert.equal(
    saveTasteArtist({ role: "seed", mbid: SEED_ARTIST, name: "Seed Artist" }, "test:wanted-taste").ok,
    true,
  );
  assert.equal(
    saveTasteArtist(
      { role: "blocked", mbid: BLOCKED_ARTIST, name: "Blocked Artist" },
      "test:wanted-taste",
    ).ok,
    true,
  );

  const seen: DiscoveryContext[] = [];
  const spy: CandidateSource<MusicRelease> = {
    id: "spy",
    label: "Spy source",
    async fetch(context) {
      seen.push(context);
      return [
        // A seed artist's release with no evidence at all: still subject to the floor.
        undatedRelease({
          releaseId: "rel-seed-quiet",
          title: "Seed Quiet",
          artistId: SEED_ARTIST,
          relevance: 0,
          popularity: 0,
        }),
      ];
    },
  };

  const registry = new WantedRegistry();
  registry.register(createMusicDomain({ sources: [spy] }));

  const runId = "run-taste-spy";
  const report = await runDiscovery(registry, "music.release", {
    runId,
    now: "2026-12-04T12:00:00Z",
    floor: 0.5,
  });

  const fetched = seen[0];
  assert.ok(fetched !== undefined, "the source was fetched");
  const taste = fetched.taste;
  assert.deepEqual(taste.seedArtists, [SEED_ARTIST]);
  assert.deepEqual(taste.blockedArtists, [BLOCKED_ARTIST]);
  assert.deepEqual(taste.extraGenres, ["ambient"]);
  assert.equal(taste.genreTopN, 7);
  assert.equal(taste.preferredGenres.ambient, 1.0, "an extra is active at weight 1.0");

  assert.equal(report.belowFloor, 1, "a seed widens the net; it does not bypass the floor");
  const [row] = rowsFor(runId);
  assert.equal(row?.outcome, "below_floor");
});

test("settings written through the store decide the run's outcomes end to end", async () => {
  resetTaste();
  write([
    { key: "preferred_genres", value: { metal: 4, ambient: 2 } },
    { key: "exclude_genres", value: ["doom metal"] },
  ]);
  assert.equal(
    saveTasteArtist(
      { role: "blocked", mbid: BLOCKED_ARTIST, name: "Blocked Artist" },
      "test:wanted-taste",
    ).ok,
    true,
  );

  const runId = "run-taste-e2e";
  const registry = musicRegistry([
    release({
      releaseId: "rel-blocked",
      title: "Blocked",
      artist: "Blocked Artist",
      artistId: BLOCKED_ARTIST,
      genres: ["metal"],
      relevance: 0.9,
    }),
    release({
      releaseId: "rel-excluded",
      title: "Excluded",
      genres: ["doom metal"],
      relevance: 0.9,
    }),
    release({ releaseId: "rel-taste", title: "Taste", genres: ["ambient"], relevance: 0 }),
    // A chart placing admits a release with no tags at all.
    release({ releaseId: "rel-plain", title: "Plain", chart: 0.5, relevance: 0.8 }),
    release({ releaseId: "rel-no-tags", title: "No Tags", artistId: SEED_ARTIST, relevance: 0.8 }),
  ]);

  const report = await runDiscovery(registry, "music.release", {
    runId,
    now: "2026-12-04T12:00:00Z",
    floor: 0.1,
  });

  assert.equal(report.considered, 5);
  assert.equal(report.rejected, 2);
  assert.equal(report.published, 3);
  assert.deepEqual(report.byGate, {
    blocked_subject: 1,
    genre_relevance: 1,
  });

  const rows = new Map(rowsFor(runId).map((row) => [row.subjectId, row]));
  assert.equal(rows.get("rel-blocked")?.gate, "blocked_subject");
  assert.equal(rows.get("rel-excluded")?.gate, "genre_relevance");
  assert.equal(rows.get("rel-taste")?.outcome, "published");
  assert.equal(rows.get("rel-taste")?.components?.relevance, 0.5, "ambient weighs 2 against 4");
  assert.equal(rows.get("rel-no-tags")?.outcome, "published");
  assert.equal(rows.get("rel-no-tags")?.components?.relevance, 0.8);
  assert.equal(rows.get("rel-plain")?.components?.relevance, 0.8);
});

test("the stored score replays from pre-weight components, taste relevance included", async () => {
  resetTaste();
  write([{ key: "preferred_genres", value: { metal: 4, ambient: 2 } }]);

  const runId = "run-taste-replay";
  const weights = { chart: 2, relevance: 3, popularity: 0.5, recency: 1, radio: 0.5 };
  const registry = musicRegistry([
    release({
      releaseId: "rel-replay",
      title: "Replay",
      genres: ["ambient"],
      relevance: 0.2,
      chart: 0.1,
      popularity: 0.3,
      radio: 0.4,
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
  assert.equal(row.components.relevance, 0.5, "the taste raised 0.2 to ambient's 0.5");

  const recomputed = scoreComponents(row.components, weights);
  assert.ok(
    Math.abs(recomputed - row.score) < 1e-9,
    `recomputed ${recomputed} vs stored ${row.score}`,
  );
});
