/**
 * The TV episode model over HTTP: placements expand into episode records, the
 * compat episode route lists them, and monitor changes persist through both
 * surfaces.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import {
  callJson,
  patchJson,
  postJson,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

let app: E2eApp;
const at = "2026-12-14T12:00:00.000Z";

before(async () => {
  app = await startE2eApp();
  const db = app.core.db();
  const insert = db.prepare(
    `INSERT INTO library_entries
       (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
        subject_name, path, size_bytes, placed_how, quality_json, components_json,
        revision_json, updated_at_ms)
     VALUES (epoch_ms(?), NULL, NULL, 'adopted', 'tv', 'episode', ?, 'The Show', ?, ?, 'adopted', NULL, '{}', NULL, NULL)`,
  );
  insert.run(at, "tvdb:81189:s01e01,2", "/library/The Show/Season 01/pack.mkv", 1000);
  insert.run(at, "tvdb:81189:s03", "/library/The Show/Season 03/season.mkv", 2000);
  insert.run(at, "tvdb:81189:absolute-5", "/library/The Show/absolute.mkv", 300);
});

after(async () => {
  await app.close();
});

test("library episodes expand season packs and absolute numbering", async () => {
  const list = await callJson(
    app,
    "/api/library/episodes?seriesKey=tvdb:81189",
  );
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.equal(list.body.page.total, 4);
  assert.deepEqual(
    list.body.items.map((item: any) => [
      item.subjectId,
      item.seasonNumber,
      item.episodeNumber,
      item.absolute,
      item.seasonPack,
      item.monitored,
    ]),
    [
      ["tvdb:81189:s1e1", 1, 1, null, false, false],
      ["tvdb:81189:s1e2", 1, 2, null, false, false],
      ["tvdb:81189:s3", 3, null, null, true, false],
      ["tvdb:81189:absolute-5", null, null, 5, false, false],
    ],
  );
  assert.deepEqual(list.body.items[0].entryIds, list.body.items[1].entryIds);
});

test("compat episodes, policy monitoring and episode monitor overrides stay in sync", async () => {
  const series = await callJson(app, "/api/v3/series?tvdbId=81189");
  assert.equal(series.status, 200);
  assert.equal(series.body.length, 1);
  const seriesId = series.body[0].id as number;

  const episodes = await callJson(app, `/api/v3/episode?seriesId=${seriesId}`);
  assert.equal(episodes.status, 200, JSON.stringify(episodes.body));
  assert.equal(episodes.body.length, 4);
  assert.equal(episodes.body[0].monitored, false, "no policy means not monitored");
  assert.equal(episodes.body.find((item: any) => item.absoluteEpisodeNumber === 5).hasFile, true);

  const policy = await patchJson(
    app,
    `/api/library/policy/${encodeURIComponent("tv:series:tvdb:81189")}`,
    { tracking: "all" },
  );
  assert.equal(policy.status, 200, JSON.stringify(policy.body));

  const monitored = await callJson(app, "/api/library/episodes?seriesKey=tvdb:81189");
  assert.ok(monitored.body.items.every((item: any) => item.monitored === true));

  const beforeFlip = await callJson(app, "/api/library/episodes?seriesKey=tvdb:81189");
  const firstSubject = beforeFlip.body.items[0].subjectId as string;
  const first = episodes.body[0];
  const flipped = await callJson(app, "/api/v3/episode/monitor", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ episodeIds: [first.id], monitored: false }),
  });
  assert.equal(flipped.status, 200, JSON.stringify(flipped.body));
  assert.equal(flipped.body[0].monitored, false);

  const reread = await callJson(app, "/api/library/episodes?seriesKey=tvdb:81189");
  const firstEpisode = reread.body.items.find((item: any) => item.subjectId === firstSubject);
  assert.ok(firstEpisode, "the episode is still in the library inventory");
  assert.equal(firstEpisode.monitored, false, "the override survives in the library route");
  const others = reread.body.items.filter((item: any) => item.subjectId !== firstSubject);
  assert.ok(others.every((item: any) => item.monitored === true));
});

test("compat POST /series writes a catalog title with a persisted policy", async () => {
  const created = await postJson(app, "/api/v3/series", {
    tvdbId: 55555,
    title: "Created Show",
    monitored: true,
    rootFolderPath: "/library",
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.monitored, true);

  const catalog = await callJson(app, "/api/library/catalog?q=Created%20Show");
  assert.equal(catalog.status, 200);
  const title = catalog.body.titles.find(
    (entry: any) => entry.catalogKey === "tv:series:tvdb:55555",
  );
  assert.ok(title, "the created series is a catalog title");
  assert.equal(title.tracking, "all");
  assert.equal(title.status, "wanted");

  const policy = await callJson(
    app,
    `/api/library/catalog/${encodeURIComponent("tv:series:tvdb:55555")}`,
  );
  assert.equal(policy.status, 200);
  assert.equal(policy.body.title.metadataState, "local");

  const listed = await callJson(app, "/api/v3/series?tvdbId=55555");
  assert.equal(listed.status, 200);
  assert.equal(listed.body.length, 1);
  assert.equal(listed.body[0].id, created.body.id);
});
