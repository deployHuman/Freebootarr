/**
 * The Overview read: window totals, the 30-day series and the folder table,
 * seeded straight into the tables the record writes.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-dashboard-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("../src/index.js");

let core: Core;
let movieRoot = "";
let sharedRoot = "";
let downloadRoot = "";

const now = new Date("2026-12-16T12:00:00.000Z");

before(async () => {
  core = await import("../src/index.js");
  core.migrate();
  movieRoot = fs.mkdtempSync(path.join(stateDir, "movies-"));
  sharedRoot = fs.mkdtempSync(path.join(stateDir, "shared-"));
  downloadRoot = fs.mkdtempSync(path.join(stateDir, "downloads-"));
  const written = core.writeSettings(
    [
      { key: "media.movie.library_root", value: movieRoot },
      { key: "import.library_root", value: sharedRoot },
      { key: "import.download_root", value: downloadRoot },
    ],
    "test",
  );
  assert.equal(written.ok, true);
});

after(() => {
  core?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

test("an empty record reports zeros and a 30-day series ending today", () => {
  const summary = core.dashboardSummary({ now, timeZone: "Europe/Stockholm" });

  assert.equal(summary.window.key, "today");
  assert.equal(summary.window.days, 1);
  assert.equal(summary.window.since, "2026-12-15T23:00:00.000Z");
  assert.equal(summary.window.timezone, "Europe/Stockholm");
  assert.equal(summary.series.length, 30);
  assert.equal(summary.series[29]?.day, "2026-12-16");
  assert.equal(summary.series[0]?.day, "2026-11-17");
  assert.deepEqual(summary.releases, { evaluated: 0, approved: 0, filtered: 0 });
  assert.deepEqual(summary.grabs, { total: 0, byState: {} });
  assert.equal(summary.imports.bytes, 0);
  assert.equal(summary.library.items, 0);
  assert.equal(summary.logs.errors, 0);
  assert.equal(summary.logs.warnings, 0);
  assert.deepEqual(summary.jobs, { running: false, enabled: 0, failed: 0, jobs: [] });
  assert.equal(summary.storage.length, 3);
});

test("counts each source once, in the window and in the daily series", () => {
  const database = core.db();

  // Decisions: two today (one accepted, one rejected), one published today,
  // one yesterday, one earlier in the 30-day series.
  const insertDecision = database.prepare(
    `INSERT INTO decisions (at_ms, media_type, subject_kind, subject_id, action, outcome, gate)
     VALUES (epoch_ms(?), ?, 'release', ?, 'grab', ?, ?)`,
  );
  insertDecision.run("2026-12-16T08:00:00.000Z", "music", "m-1", "approved", null);
  insertDecision.run("2026-12-16T09:00:00.000Z", "music", "m-2", "rejected", "not_wanted");
  insertDecision.run("2026-12-16T10:00:00.000Z", "tv", "t-1", "published", null);
  insertDecision.run("2026-12-15T22:30:00.000Z", "movie", "v-1", "approved", null);
  insertDecision.run("2026-11-20T12:00:00.000Z", "movie", "v-2", "rejected", "not_wanted");

  // Grabs: one today, one yesterday.
  const insertGrab = database.prepare(
    `INSERT INTO grabs (id, release_id, state, last_seen_at_ms, created_at_ms, updated_at_ms)
     VALUES (?, 'release', ?, 0, ?, ?)`,
  );
  const todayMs = Date.parse("2026-12-16T10:00:00.000Z");
  const yesterdayMs = Date.parse("2026-12-15T22:00:00.000Z");
  insertGrab.run("grab-today", "finished", todayMs, todayMs);
  insertGrab.run("grab-yesterday", "failed", yesterdayMs, yesterdayMs);

  // Imports: committed with two placed files and one failed today, plus one
  // committed yesterday.
  const insertImport = database.prepare(
    `INSERT INTO imports (id, source, state, target_root, planned_json, result_json, reason,
                          created_at_ms, updated_at_ms)
     VALUES (?, 'manual', ?, ?, '{}', ?, ?, ?, ?)`,
  );
  insertImport.run(
    "import-today",
    "placed",
    sharedRoot,
    "{}",
    null,
    Date.parse("2026-12-16T08:30:00.000Z"),
    Date.parse("2026-12-16T08:35:00.000Z"),
  );
  insertImport.run(
    "import-failed",
    "failed",
    sharedRoot,
    null,
    "placement refused",
    Date.parse("2026-12-16T09:00:00.000Z"),
    Date.parse("2026-12-16T09:00:00.000Z"),
  );
  insertImport.run(
    "import-yesterday",
    "placed",
    sharedRoot,
    "{}",
    null,
    Date.parse("2026-12-15T22:00:00.000Z"),
    Date.parse("2026-12-15T22:00:00.000Z"),
  );
  const insertFile = database.prepare(
    `INSERT INTO import_files (import_id, source_path, target_path, size_bytes, placed_as, state)
     VALUES (?, ?, ?, ?, 'link', 'placed')`,
  );
  insertFile.run("import-today", "/s1", "/t1", 1000);
  insertFile.run("import-today", "/s2", "/t2", 2000);
  insertFile.run("import-yesterday", "/s3", "/t3", 500);
  database.exec("UPDATE imports SET state = 'committed' WHERE state = 'placed'");

  // Library placements: one movie today, one music ten days ago, one old row.
  const insertEntry = database.prepare(
    `INSERT INTO library_entries
       (recorded_at_ms, media_type, subject_kind, subject_id, subject_name, path, size_bytes,
        placed_how, origin)
     VALUES (epoch_ms(?), ?, 'release', ?, 'Item', ?, ?, 'adopted', 'adopted')`,
  );
  insertEntry.run("2026-12-16T07:00:00.000Z", "movie", "v-1", `${movieRoot}/Movies/v-1.mkv`, 4000);
  insertEntry.run("2026-12-06T07:00:00.000Z", "music", "m-1", `${sharedRoot}/Music/m-1.flac`, 8000);
  insertEntry.run("2026-01-01T07:00:00.000Z", "tv", "t-1", `${sharedRoot}/TV/t-1.mkv`, 100);

  // Logs: one error and one warning today, one error yesterday.
  const insertLog = database.prepare(
    `INSERT INTO logs (at_ms, level, module, message) VALUES (epoch_ms(?), ?, ?, 'message')`,
  );
  insertLog.run("2026-12-16T08:00:00.000Z", "error", "core.import");
  insertLog.run("2026-12-16T09:00:00.000Z", "warn", "core.downloads");
  insertLog.run("2026-12-16T10:00:00.000Z", "info", "core.library");
  insertLog.run("2026-12-15T22:00:00.000Z", "error", "core.import");

  const wanted = [
    {
      id: "wanted-1",
      domainId: "music.release",
      mediaType: "music" as const,
      subjectKind: "release",
      subjectId: "m-1",
      subjectName: "Album One",
      state: "wanted" as const,
      reason: null,
      createdAt: "2026-12-16T06:00:00.000Z",
      updatedAt: "2026-12-16T06:00:00.000Z",
      runId: null,
      origin: "manual" as const,
    },
    {
      id: "wanted-2",
      domainId: "music.release",
      mediaType: "music" as const,
      subjectKind: "release",
      subjectId: "m-2",
      subjectName: "Album Two",
      state: "found" as const,
      reason: null,
      createdAt: "2026-12-01T06:00:00.000Z",
      updatedAt: "2026-12-01T06:00:00.000Z",
      runId: null,
      origin: "manual" as const,
    },
    {
      id: "wanted-3",
      domainId: "movie.feature",
      mediaType: "movie" as const,
      subjectKind: "movie",
      subjectId: "v-1",
      subjectName: "Film",
      state: "wanted" as const,
      reason: null,
      createdAt: "2026-12-16T07:00:00.000Z",
      updatedAt: "2026-12-16T07:00:00.000Z",
      runId: null,
      origin: "manual" as const,
    },
  ];

  const summary = core.dashboardSummary({
    now,
    timeZone: "Europe/Stockholm",
    wantedItems: wanted,
    jobs: {
      running: true,
      jobs: [
        {
          id: "rss-sync",
          label: "RSS sync",
          description: "sync",
          schedule: { kind: "interval", everyMs: 60_000, cron: null },
          enabled: true,
          settings: null,
          timeoutMs: null,
          nextDue: null,
          running: false,
          lastRun: {
            id: "run-1",
            jobId: "rss-sync",
            startedAt: "2026-12-16T08:00:00.000Z",
            finishedAt: "2026-12-16T08:00:01.000Z",
            status: "failed",
            durationMs: 1000,
            error: "boom",
            summary: null,
          },
        },
      ],
      runs: [
        {
          id: "run-1",
          jobId: "rss-sync",
          startedAt: "2026-12-16T08:00:00.000Z",
          finishedAt: "2026-12-16T08:00:01.000Z",
          status: "failed",
          durationMs: 1000,
          error: "boom",
          summary: null,
        },
        {
          id: "run-old",
          jobId: "rss-sync",
          startedAt: "2026-12-01T08:00:00.000Z",
          finishedAt: "2026-12-01T08:00:01.000Z",
          status: "timed-out",
          durationMs: 1000,
          error: "slow",
          summary: null,
        },
      ],
    },
  });

  // Window: today in Stockholm.
  assert.deepEqual(summary.releases, { evaluated: 3, approved: 2, filtered: 1 });
  assert.equal(summary.media.music.evaluated, 2);
  assert.equal(summary.media.music.approved, 1);
  assert.equal(summary.media.music.filtered, 1);
  assert.equal(summary.media.tv.approved, 1);
  assert.equal(summary.media.movie.evaluated, 0);

  // 7 days includes yesterday's movie and grab; 30 days includes the series.
  const week = core.dashboardSummary({ window: "7d", now, timeZone: "Europe/Stockholm", wantedItems: wanted });
  assert.equal(week.window.days, 7);
  assert.equal(week.window.since, "2026-12-09T23:00:00.000Z");
  assert.equal(week.media.movie.evaluated, 1);
  assert.equal(week.grabs.total, 2);
  assert.equal(week.imports.committed, 2);
  assert.equal(week.imports.bytes, 3500);
  assert.equal(week.library.added.items, 1);
  assert.equal(week.library.added.bytes, 4000);
  const month = core.dashboardSummary({ window: "30d", now, timeZone: "Europe/Stockholm", wantedItems: wanted });
  assert.equal(month.library.added.items, 2);
  assert.equal(month.library.added.bytes, 12000);
  assert.equal(week.logs.errors, 2);
  assert.equal(week.logs.warnings, 1);

  // Daily series carries each source on its local day.
  const today = summary.series[29];
  assert.equal(today?.day, "2026-12-16");
  assert.equal(today?.decisions.music, 2);
  assert.equal(today?.approved.music, 1);
  assert.equal(today?.decisions.tv, 1);
  assert.equal(today?.wantedAdded.music, 1);
  assert.equal(today?.wantedAdded.movie, 1);
  assert.equal(today?.libraryAdded.movie, 1);
  assert.equal(today?.grabs, 1);
  assert.equal(today?.importsCommitted, 1);
  assert.equal(today?.importedBytes, 3000);
  const yesterday = summary.series[28];
  assert.equal(yesterday?.decisions.movie, 1);
  assert.equal(yesterday?.grabs, 1);
  assert.equal(yesterday?.importsCommitted, 1);
  assert.equal(yesterday?.importedBytes, 500);
  const earlier = summary.series.find((day) => day.day === "2026-11-20");
  assert.equal(earlier?.decisions.movie, 1);

  // Grabs and imports this window.
  assert.equal(summary.grabs.total, 1);
  assert.deepEqual(summary.grabs.byState, { finished: 1 });
  assert.equal(summary.imports.total, 2);
  assert.equal(summary.imports.committed, 1);
  assert.equal(summary.imports.failed, 1);
  assert.equal(summary.imports.bytes, 3000);
  assert.equal(summary.imports.files, 2);

  // Library totals are all-time; additions are today's.
  assert.equal(summary.library.items, 3);
  assert.equal(summary.library.bytes, 12100);
  assert.deepEqual(summary.library.byMediaType.movie, { items: 1, bytes: 4000 });
  assert.deepEqual(summary.library.byMediaType.music, { items: 1, bytes: 8000 });
  assert.deepEqual(summary.library.added, { items: 1, bytes: 4000 });

  // Wanted: discovered in window, total and state from the live list.
  assert.equal(summary.media.music.discovered, 1);
  assert.equal(summary.media.music.wantedTotal, 2);
  assert.deepEqual(summary.media.music.wantedByState, { wanted: 1, found: 1 });
  assert.equal(summary.media.movie.discovered, 1);
  assert.equal(summary.media.movie.wantedTotal, 1);

  // Logs in window: today's error and warning, plus the info count.
  assert.equal(summary.logs.total, 3);
  assert.equal(summary.logs.errors, 1);
  assert.equal(summary.logs.warnings, 1);
  assert.deepEqual(summary.logs.byLevel.error, 1);
  assert.deepEqual(summary.logs.modules[0], { module: "core.import", errors: 1, warnings: 0 });

  // Jobs: only the run inside today's window counts as failed.
  assert.equal(summary.jobs.running, true);
  assert.equal(summary.jobs.enabled, 1);
  assert.equal(summary.jobs.failed, 1);
  assert.equal(summary.jobs.jobs[0]?.lastStatus, "failed");
  assert.equal(summary.jobs.jobs[0]?.lastError, "boom");

  // Mapped folders: managed bytes per configured root, plus disk facts.
  const movies = summary.storage.find((root) => root.path === movieRoot);
  assert.equal(movies?.kind, "library");
  assert.deepEqual(movies?.mediaTypes, ["movie"]);
  assert.equal(movies?.items, 1);
  assert.equal(movies?.bytes, 4000);
  assert.equal(movies?.accessible, true);
  assert.equal(typeof movies?.freeBytes, "number");
  const shared = summary.storage.find((root) => root.path === sharedRoot);
  assert.deepEqual(shared?.mediaTypes, ["music", "tv"]);
  assert.equal(shared?.items, 2);
  assert.equal(shared?.bytes, 8100);
  const downloads = summary.storage.find((root) => root.path === downloadRoot);
  assert.equal(downloads?.kind, "download");
  assert.equal(downloads?.items, null);
  assert.equal(downloads?.bytes, null);
});
