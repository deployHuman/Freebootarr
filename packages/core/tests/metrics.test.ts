/**
 * The scrape snapshot: every number is a count over a table the record writes,
 * so the test seeds those tables instead of mocking a collector.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-metrics-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type DbModule = typeof import("../src/db.js");
type MigrationsModule = typeof import("../src/migrations.js");
type MetricsModule = typeof import("../src/metrics.js");
type EventsModule = typeof import("../src/events/index.js");

let dbmod: DbModule;
let migrations: MigrationsModule;
let metrics: MetricsModule;
let events: EventsModule;

before(async () => {
  dbmod = await import("../src/db.js");
  migrations = await import("../src/migrations.js");
  metrics = await import("../src/metrics.js");
  events = await import("../src/events/index.js");
  migrations.migrate();
});

after(() => {
  dbmod?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

test("the snapshot counts decisions, grabs, imports and library rows by their own columns", () => {
  const database = dbmod.db();

  const decision = database
    .prepare(
      `INSERT INTO decisions (at_ms, media_type, subject_kind, subject_id, action, outcome)
       VALUES (epoch_ms(?), 'music', 'release', ?, 'grab', 'approved')`,
    )
    .run("2026-12-05T00:00:00Z", "release-1");
  database
    .prepare(
      `INSERT INTO decisions (at_ms, media_type, subject_kind, subject_id, action, outcome, gate)
       VALUES (epoch_ms(?), 'movie', 'movie', ?, 'grab', 'rejected', 'not_wanted')`,
    )
    .run("2026-12-05T00:00:00Z", "movie-1");

  database
    .prepare(
      `INSERT INTO grabs (id, release_id, state, last_seen_at_ms, created_at_ms, updated_at_ms)
       VALUES ('grab-1', 'release-1', 'sent', 0, 0, 0)`,
    )
    .run();

  database
    .prepare(
      `INSERT INTO imports (id, grab_id, source, state, target_root, planned_json, created_at_ms, updated_at_ms)
       VALUES ('import-1', NULL, 'manual', 'placing', '/library', '{}', 0, 0)`,
    )
    .run();

  database
    .prepare(
      `INSERT INTO library_entries
         (recorded_at_ms, decided_at_ms, decision_id, media_type, subject_kind, subject_id,
          subject_name, path, size_bytes, placed_how)
       VALUES (epoch_ms(?), epoch_ms(?), ?, 'music', 'release', 'release-1', 'Album', '/library/album/file.flac', 100, 'link')`,
    )
    .run("2026-12-05T00:00:00Z", "2026-12-05T00:00:00Z", Number(decision.lastInsertRowid));

  events.appendEvent({ type: "test.event", actor: "test" });

  const snapshot = metrics.collectMetrics();
  assert.equal(snapshot.schemaVersion, migrations.LATEST_VERSION);
  assert.equal(snapshot.events, 1);
  assert.deepEqual(snapshot.grabs, [{ labels: { state: "sent" }, value: 1 }]);
  assert.deepEqual(snapshot.imports, [{ labels: { state: "placing" }, value: 1 }]);
  assert.deepEqual(
    snapshot.library.map((entry) => [entry.labels.media_type, entry.labels.bytes, entry.value]),
    [["music", "100", 1]],
  );
  assert.deepEqual(
    snapshot.decisions.map((entry) => [entry.labels.media_type, entry.labels.outcome, entry.value]),
    [
      ["movie", "rejected", 1],
      ["music", "approved", 1],
    ],
  );

  const text = metrics.renderMetrics({
    ...snapshot,
    process: { rssBytes: 2048, uptimeSeconds: 12 },
  });
  assert.match(text, /^# HELP freebootarr_up /m);
  assert.match(text, /^freebootarr_schema_version \d+$/m);
  assert.match(text, /^freebootarr_decisions_total\{media_type="music",outcome="approved"\} 1$/m);
  assert.match(text, /^freebootarr_events_total 1$/m);
  assert.match(text, /^freebootarr_library_bytes\{media_type="music"\} 100$/m);
  assert.match(text, /^freebootarr_process_resident_memory_bytes 2048$/m);
});

test("label values are escaped, so a quote cannot break the exposition", () => {
  const text = metrics.renderMetrics({
    schemaVersion: 1,
    decisions: [{ labels: { media_type: 'a"b\\c', outcome: "approved" }, value: 1 }],
    events: 0,
    grabs: [],
    imports: [],
    library: [],
  });
  assert.match(text, /media_type="a\\"b\\\\c"/);
});
