/**
 * The scheduled Taste-aware music pass.
 *
 * Unlike the RSS passes, this handler runs the discovery composition the Taste
 * profile shapes. The fixture supplies a source at the port, so the test proves
 * the wiring without a network: genre-matched releases promote, an untagged
 * release is scored on its own signals instead of rejected, and the wanted cap
 * holds the lower-scoring survivors.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { JobContext } from "@freebootarr/core";

const stateDir = fs.mkdtempSync(path.join(process.cwd(), ".tmp-jobs-music-discovery-"));
process.env.FREEBOOTARR_STATE_DIR = stateDir;
delete process.env.OVERTURE_STATE_DIR;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("@freebootarr/core");
type JobsModule = typeof import("../src/jobs.js");
type MusicRelease = import("@freebootarr/core").MusicReleaseCandidate;
type WantedRegistry = import("@freebootarr/core").WantedRegistry;
type MusicDiscoverySummary = import("../src/jobs.js").MusicDiscoverySummary;

const NOW = "2026-12-04T12:00:00Z";
const ARTIST_ID = "11111111-1111-1111-1111-111111111111";

let core: Core;
let jobs: JobsModule;

before(async () => {
  core = await import("@freebootarr/core");
  core.migrate();
  jobs = await import("../src/jobs.js");
});

after(() => {
  core.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function context(signal?: AbortSignal): JobContext {
  return {
    now: Date.parse(NOW),
    signal: signal ?? new AbortController().signal,
    log: core.NOOP_LOGGER,
    emit: () => undefined,
  };
}

function release(overrides: Partial<MusicRelease> = {}): MusicRelease {
  return {
    releaseId: "rel-default",
    artistId: ARTIST_ID,
    artist: "Test Artist",
    title: "Test Release",
    released: "2026-12-04",
    relevance: 0.5,
    ...overrides,
  };
}

function registryOf(releases: readonly MusicRelease[], fetches?: { count: number }): WantedRegistry {
  return new core.WantedRegistry().register(
    core.createMusicDomain({
      sources: [
        {
          id: "fixture",
          label: "Fixture",
          async fetch() {
            if (fetches !== undefined) fetches.count += 1;
            return releases;
          },
        },
      ],
    }),
  );
}

test("music discovery runs the Taste gates, promotes the best survivor and records a cap hold", async () => {
  const store = new core.WantedStore({
    file: path.join(stateDir, "wanted", "music-discovery.json"),
    clock: () => NOW,
    limitsFor: () => ({ maxPerDay: 1, maxTotal: 10 }),
  });
  const registry = registryOf([
    release({ releaseId: "rel-taste-high", title: "Taste High", genres: ["melodic"], relevance: 0.9 }),
    release({ releaseId: "rel-taste-low", title: "Taste Low", genres: ["melodic"], relevance: 0.5 }),
    release({ releaseId: "rel-no-tags", title: "No Tags", relevance: 0.9 }),
  ]);

  const summary = (await jobs.createMusicDiscoveryHandler({
    registry,
    store,
    settings: core.effectiveSettings(),
    now: () => NOW,
  })(context())) as MusicDiscoverySummary;

  assert.equal(summary.wired, true);
  assert.equal(summary.domainId, "music.release");
  assert.equal(summary.published, 3, "tagged matches and the untagged release publish");
  assert.equal(summary.rejected, 0, "missing MusicBrainz tags are not a rejection");
  assert.equal(summary.promoted, 1);
  assert.equal(summary.held, 2);
  assert.equal(store.list().length, 1);
  assert.equal(store.list()[0]?.subjectId, "rel-taste-high");

  const rows = core.queryDecisions({ runId: summary.runId, limit: 100 });
  const untagged = rows.find((row) => row.subjectId === "rel-no-tags");
  assert.equal(untagged?.outcome, "published");
  assert.equal(untagged?.components?.relevance, 0.9);
  assert.equal(
    core.listEvents({ type: "wanted.cap.held", runId: summary.runId, limit: 10 }).length,
    1,
  );
});

test("the music discovery job still adds wanted items when auto-download is off", async () => {
  const settings = core.effectiveSettings();
  const off = {
    ...settings,
    media: { ...settings.media, music: { ...settings.media.music, acquire: false } },
  };
  const store = new core.WantedStore({
    file: path.join(stateDir, "wanted", "music-discovery-acquire-off.json"),
    clock: () => NOW,
    limitsFor: () => ({ maxPerDay: 10, maxTotal: 10 }),
  });
  const summary = (await jobs.createMusicDiscoveryHandler({
    registry: registryOf([
      release({ releaseId: "rel-saved", title: "Saved For Later", genres: ["melodic"], relevance: 0.9 }),
    ]),
    store,
    settings: off,
    now: () => NOW,
  })(context())) as MusicDiscoverySummary;

  assert.equal(summary.wired, true);
  assert.equal(summary.promoted, 1);
  assert.equal(store.list()[0]?.subjectId, "rel-saved");
});

test("the music discovery job is an honest no-op when music auto-discovery is off", async () => {
  const fetches = { count: 0 };
  const settings = core.effectiveSettings();
  const off = {
    ...settings,
    media: { ...settings.media, music: { ...settings.media.music, discover: false } },
  };
  const summary = (await jobs.createMusicDiscoveryHandler({
    registry: registryOf([release()], fetches),
    settings: off,
    now: () => NOW,
  })(context())) as MusicDiscoverySummary;

  assert.deepEqual(summary, { wired: false, reason: "music auto-discovery is off" });
  assert.equal(fetches.count, 0);
});

test("the music discovery job is an honest no-op when music is disabled", async () => {
  const fetches = { count: 0 };
  const settings = core.effectiveSettings();
  const off = {
    ...settings,
    media: { ...settings.media, music: { ...settings.media.music, enabled: false } },
  };
  const summary = (await jobs.createMusicDiscoveryHandler({
    registry: registryOf([release()], fetches),
    settings: off,
    now: () => NOW,
  })(context())) as MusicDiscoverySummary;

  assert.deepEqual(summary, { wired: false, reason: "music is disabled" });
  assert.equal(fetches.count, 0);
});

test("the music discovery job refuses to start on an aborted signal", async () => {
  const fetches = { count: 0 };
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    async () =>
      jobs.createMusicDiscoveryHandler({
        registry: registryOf([release()], fetches),
        settings: core.effectiveSettings(),
        now: () => NOW,
      })(context(controller.signal)),
    /music discovery aborted/,
  );
  assert.equal(fetches.count, 0);
});

test("music discovery honours the per-run wanted cap from settings", async () => {
  const store = new core.WantedStore({
    file: path.join(stateDir, "wanted", "music-per-run.json"),
    clock: () => NOW,
  });
  const registry = registryOf([
    release({ releaseId: "rel-run-a", title: "Run A", genres: ["melodic"], relevance: 0.9 }),
    release({ releaseId: "rel-run-b", title: "Run B", genres: ["melodic"], relevance: 0.8 }),
  ]);
  const settings = core.effectiveSettings();
  const capped = {
    ...settings,
    media: {
      ...settings.media,
      music: {
        ...settings.media.music,
        wanted: { ...settings.media.music.wanted, max_per_run: 1 },
      },
    },
  };
  const summary = (await jobs.createMusicDiscoveryHandler({
    registry,
    store,
    settings: capped,
    now: () => NOW,
  })(context())) as MusicDiscoverySummary;

  assert.equal(summary.published, 2);
  assert.equal(summary.promoted, 1);
  assert.equal(summary.held, 1);
  assert.equal(store.list().length, 1);
});
