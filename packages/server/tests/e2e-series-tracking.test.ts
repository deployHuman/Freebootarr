/**
 * Series tracking through the real app.
 *
 * The policy route writes a tracked TV policy, the job route runs the wired
 * handler, and `/api/wanted` reads back the persisted season-pack wanted item.
 * The provider refresh is the only fake; the database, policy selector,
 * episode-season derivation and wanted store are the real ones.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { createJobDefinitions, createJobsDeps } from "../src/jobs.js";
import { createSeriesTrackingHandler } from "../src/jobs/series-tracking.js";
import {
  callJson,
  patchJson,
  postJson,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

const NOW = "2026-12-18T10:00:00.000Z";
const KEY = "tv:series:tmdb:456";

let app: E2eApp;
let refreshedKeys: readonly string[] = [];
let episodeLookups: string[] = [];

function season(seasonNumber: number): Record<string, unknown> {
  return {
    seriesId: "456",
    seasonNumber,
    name: `Season ${seasonNumber}`,
    overview: null,
    airDate: "2020-01-01",
    episodeCount: 22,
    poster: null,
  };
}

function episodes(seasonNumber: number, numbers: readonly number[]): Record<string, unknown>[] {
  return numbers.map((episodeNumber) => ({
    seriesId: "456",
    seasonNumber,
    episodeNumber,
    title: `Episode ${episodeNumber}`,
    overview: null,
    airDate: "2020-01-15",
    runtimeMinutes: null,
    still: null,
  }));
}

before(async () => {
  app = await startE2eApp({
    setup: (core) => {
      const handler = createSeriesTrackingHandler({
        composition: {
          refreshSeries: async (keys) => {
            refreshedKeys = keys;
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
          episodesForSeries: async (input) => {
            episodeLookups = [`${input.providerId}:${input.seasonNumbers.join(",")}`];
            const episodesBySeason = new Map(
              input.seasonNumbers.map((seasonNumber) => [
                seasonNumber,
                episodes(seasonNumber, [1, 2, 3]) as never,
              ]),
            );
            return { episodesBySeason, failedSeasons: [] };
          },
        },
        acquisitionEnabled: () => true,
      });
      const acquisition = {
        store: new core.MemoryGrabStore(),
        service: new core.ProviderService(),
      };
      return {
        jobs: createJobsDeps({
          jobs: createJobDefinitions(acquisition, { "series-tracking": handler }),
          clock: () => Date.parse(NOW),
        }),
      };
    },
  });

  const db = app.core.db();
  db.prepare(
    `INSERT INTO library_entries
       (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
        subject_name, path, size_bytes, placed_how, quality_json, components_json,
        revision_json, updated_at_ms)
     VALUES (epoch_ms(?), NULL, NULL, 'adopted', 'tv', 'episode', ?, 'The Simpsons',
             ?, 1024, 'adopted', NULL, NULL, NULL, NULL)`,
  ).run(
    NOW,
    "tmdb:456:s1e1",
    "/tv/The Simpsons (1989)/Season 1/The Simpsons - S01E01.mkv",
  );
  // The subject id says one episode; the file name says the file covers E01
  // and E02, and the own-season scan must read both from the path.
  db.prepare(
    `INSERT INTO library_entries
       (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
        subject_name, path, size_bytes, placed_how, quality_json, components_json,
        revision_json, updated_at_ms)
     VALUES (epoch_ms(?), NULL, NULL, 'adopted', 'tv', 'episode', ?, 'The Simpsons',
             ?, 1024, 'adopted', NULL, NULL, NULL, NULL)`,
  ).run(
    NOW,
    "tmdb:456:s2e1",
    "/tv/The Simpsons (1989)/Season 2/The Simpsons - S02E01E02 - Double Trouble.mkv",
  );
  db.prepare(
    `INSERT INTO subject_metadata
       (catalog_key, media_type, subject_kind, subject_id, name, sort_name, year, overview,
        provider, provider_id, poster_ref_json, backdrop_ref_json, details_json,
        artwork_refs_json, local_nfo_path, local_art_json, provenance_json, state,
        fetched_at_ms, updated_at_ms)
     VALUES (?, 'tv', 'series', 'tmdb:456', 'The Simpsons', NULL, 1989, NULL,
             'tmdb', '456', NULL, NULL, ?, '[]', NULL, '[]', '{"name":"tmdb"}', 'online',
             epoch_ms(?), epoch_ms(?))`,
  ).run(KEY, JSON.stringify({ seasons: [season(1), season(2), season(3)] }), NOW, NOW);
  const changed = await patchJson(app, `/api/library/policy/${encodeURIComponent(KEY)}`, {
    tracking: "future",
  });
  assert.equal(changed.status, 200);
});

after(async () => {
  await app.close();
});

test("series tracking persists future-season wanted packs and is idempotent", async () => {
  const ran = await postJson(app, "/api/jobs/series-tracking/run", {});
  assert.equal(ran.status, 200, JSON.stringify(ran.body));
  assert.equal(ran.body.run.status, "ok");
  assert.deepEqual(refreshedKeys, [KEY]);
  assert.equal(ran.body.run.summary.created, 1);
  assert.equal(ran.body.run.summary.policies[0]?.action, "synced");

  const wanted = await callJson(app, "/api/wanted?mediaType=tv");
  assert.equal(wanted.status, 200);
  assert.equal(wanted.body.items.length, 1);
  assert.equal(wanted.body.items[0].subjectId, "tmdb:456:s3");
  assert.equal(wanted.body.items[0].subjectName, "The Simpsons S3");
  assert.equal(wanted.body.items[0].state, "wanted");
  assert.equal(wanted.body.items[0].origin, "tracking");
  assert.equal(wanted.body.items[0].reason, "forward tracking");

  const catalog = await callJson(app, "/api/library/catalog?q=simpsons");
  assert.equal(catalog.status, 200);
  assert.equal(catalog.body.titles[0]?.tracking, "future");
  assert.equal(catalog.body.titles[0]?.wantedCount, 1);
  assert.equal(catalog.body.titles[0]?.status, "partial");

  const again = await postJson(app, "/api/jobs/series-tracking/run", {});
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(again.body.run.summary.created, 0);
  assert.equal(again.body.run.summary.policies[0]?.action, "up-to-date");
  const wantedAgain = await callJson(app, "/api/wanted?mediaType=tv");
  assert.equal(wantedAgain.body.items.length, 1);
});

test("switching to all scans owned seasons for missing episodes and keeps whole missing seasons as packs", async () => {
  const changed = await patchJson(app, `/api/library/policy/${encodeURIComponent(KEY)}`, {
    tracking: "all",
  });
  assert.equal(changed.status, 200);

  const ran = await postJson(app, "/api/jobs/series-tracking/run", {});
  assert.equal(ran.status, 200, JSON.stringify(ran.body));
  assert.equal(ran.body.run.status, "ok");
  assert.deepEqual(episodeLookups, ["456:1,2"]);
  assert.equal(ran.body.run.summary.created, 3);
  assert.equal(ran.body.run.summary.policies[0]?.action, "synced");
  assert.deepEqual(
    (ran.body.run.summary.policies[0]?.episodes ?? []).map(
      (entry: { subjectId: string; action: string }) => [entry.subjectId, entry.action],
    ),
    [
      ["tmdb:456:s1e2", "created"],
      ["tmdb:456:s1e3", "created"],
      ["tmdb:456:s2e3", "created"],
    ],
  );

  const wanted = await callJson(app, "/api/wanted?mediaType=tv");
  assert.equal(wanted.status, 200);
  assert.deepEqual(
    wanted.body.items.map((item: { subjectId: string; reason: string }) => [
      item.subjectId,
      item.reason,
    ]).sort(),
    [
      ["tmdb:456:s1e2", "missing episode"],
      ["tmdb:456:s1e3", "missing episode"],
      ["tmdb:456:s2e3", "missing episode"],
      ["tmdb:456:s3", "forward tracking"],
    ],
  );

  const again = await postJson(app, "/api/jobs/series-tracking/run", {});
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(again.body.run.summary.created, 0);
  assert.equal(again.body.run.summary.policies[0]?.action, "up-to-date");
});
