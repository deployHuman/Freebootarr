/**
 * GET /api/dashboard over HTTP: one read-only aggregate over the record, the
 * wanted store and the scheduler's runs, with the window param validated.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { callJson, startE2eApp, type E2eApp } from "./e2e-support.js";

let app: E2eApp;
let libraryRoot = "";

before(async () => {
  app = await startE2eApp();
  libraryRoot = path.join(app.stateDir, "library");
  fs.mkdirSync(libraryRoot, { recursive: true });

  const settings = await callJson(app, "/api/settings", {
    method: "PATCH",
    body: JSON.stringify({
      updates: [{ key: "import.library_root", value: libraryRoot, note: "e2e-dashboard" }],
    }),
  });
  assert.equal(settings.status, 200, JSON.stringify(settings.body));

  const database = app.core.db();
  const nowIso = new Date(Date.now() - 1000).toISOString();
  const nowMs = Date.now() - 2000;

  database
    .prepare(
      `INSERT INTO decisions (at_ms, media_type, subject_kind, subject_id, subject_name, action, outcome)
       VALUES (epoch_ms(?), 'music', 'release', 'rel-1', 'Album One', 'grab', 'approved')`,
    )
    .run(nowIso);
  database
    .prepare(
      `INSERT INTO grabs (id, release_id, state, last_seen_at_ms, created_at_ms, updated_at_ms)
       VALUES ('grab-e2e', 'rel-1', 'finished', 0, ?, ?)`,
    )
    .run(nowMs, nowMs);
  database
    .prepare(
      `INSERT INTO imports (id, source, state, target_root, planned_json, result_json, created_at_ms, updated_at_ms)
       VALUES ('import-e2e', 'manual', 'placed', ?, '{}', '{}', ?, ?)`,
    )
    .run(libraryRoot, nowMs, nowMs);
  database
    .prepare(
      `INSERT INTO import_files (import_id, source_path, target_path, size_bytes, placed_as, state)
       VALUES ('import-e2e', '/source/track.flac', ?, 4096, 'copy', 'placed')`,
    )
    .run(`${libraryRoot}/Album One/track.flac`);
  database.exec("UPDATE imports SET state = 'committed' WHERE id = 'import-e2e'");
  database
    .prepare(
      `INSERT INTO library_entries
         (recorded_at_ms, media_type, subject_kind, subject_id, subject_name, path, size_bytes,
          placed_how, origin)
       VALUES (epoch_ms(?), 'music', 'release', 'rel-1', 'Album One', ?, 8192, 'adopted', 'adopted')`,
    )
    .run(nowIso, `${libraryRoot}/Album One/track.flac`);
  database
    .prepare(
      `INSERT INTO logs (at_ms, level, module, message) VALUES (epoch_ms(?), 'error', 'core.import', 'refused')`,
    )
    .run(nowIso);

  const wanted = await callJson(app, "/api/wanted", {
    method: "POST",
    body: JSON.stringify({
      domainId: "music.release",
      subjectId: "rel-1",
      subjectName: "Album One",
    }),
  });
  assert.equal(wanted.status, 201, JSON.stringify(wanted.body));
});

after(async () => {
  await app.close();
});

test("the default window reports today's activity and the 30-day series", async () => {
  const response = await callJson(app, "/api/dashboard");
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const body = response.body;

  assert.equal(body.window.key, "today");
  assert.equal(body.window.days, 1);
  assert.equal(body.window.timezone, "UTC");
  assert.equal(body.series.length, 30);
  assert.equal(body.releases.evaluated, 1);
  assert.equal(body.releases.approved, 1);
  assert.equal(body.media.music.evaluated, 1);
  assert.equal(body.media.music.approved, 1);
  assert.equal(body.media.music.discovered, 1);
  assert.equal(body.media.music.wantedTotal, 1);
  assert.equal(body.media.music.libraryItems, 1);
  assert.equal(body.media.music.libraryBytes, 8192);
  assert.equal(body.grabs.total, 1);
  assert.equal(body.grabs.byState.finished, 1);
  assert.equal(body.imports.committed, 1);
  assert.equal(body.imports.bytes, 4096);
  assert.equal(body.imports.files, 1);
  assert.equal(body.library.items, 1);
  assert.equal(body.library.bytes, 8192);
  assert.equal(body.logs.errors, 1);
  assert.equal(body.logs.modules[0].module, "core.import");

  const today = body.series[29];
  assert.equal(today.decisions.music, 1);
  assert.equal(today.approved.music, 1);
  assert.equal(today.wantedAdded.music, 1);
  assert.equal(today.libraryAdded.music, 1);
  assert.equal(today.grabs, 1);
  assert.equal(today.importsCommitted, 1);
  assert.equal(today.importedBytes, 4096);

  const root = body.storage.find((entry: { path: string }) => entry.path === libraryRoot);
  assert.ok(root, "the configured library root is listed");
  assert.equal(root.kind, "library");
  assert.deepEqual(root.mediaTypes, ["music", "movie", "tv"]);
  assert.equal(root.items, 1);
  assert.equal(root.bytes, 8192);
  assert.equal(root.accessible, true);

  assert.equal(typeof body.jobs.running, "boolean");
  assert.equal(Array.isArray(body.jobs.jobs), true);
});

test("the window chooses the summary range and rejects an unknown value", async () => {
  const week = await callJson(app, "/api/dashboard?window=7d");
  assert.equal(week.status, 200);
  assert.equal(week.body.window.key, "7d");
  assert.equal(week.body.window.days, 7);

  const month = await callJson(app, "/api/dashboard?window=30d");
  assert.equal(month.status, 200);
  assert.equal(month.body.window.days, 30);

  const invalid = await callJson(app, "/api/dashboard?window=year");
  assert.equal(invalid.status, 400);
  assert.match(JSON.stringify(invalid.body), /today, 7d, 30d/);

  const wrongMethod = await callJson(app, "/api/dashboard", { method: "POST", body: "{}" });
  assert.equal(wrongMethod.status, 405);
});

test("the API index advertises the route", async () => {
  const index = await callJson(app, "/api");
  assert.equal(index.status, 200);
  assert.ok(index.body.endpoints.includes("/api/dashboard"));
});
