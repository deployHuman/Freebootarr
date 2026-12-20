import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-stats-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("../src/index.js");

let core: Core;

before(async () => {
  core = await import("../src/index.js");
  core.migrate();
});

after(() => {
  core.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function record(overrides: Record<string, unknown>): void {
  core.recordDecision({
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "s-1",
    action: "grab",
    outcome: "approved",
    ...overrides,
  });
}

test("an empty record reports zeros, not nulls", () => {
  const stats = core.decisionStats();

  assert.equal(stats.total, 0);
  assert.deepEqual(stats.byOutcome, {});
  assert.deepEqual(stats.byGate, []);
  assert.equal(stats.latestAt, null);
});

test("counts group by outcome, media type, primary gate and every reason", () => {
  record({ mediaType: "tv", subjectId: "a", outcome: "approved" });
  record({ mediaType: "movie", subjectId: "b", outcome: "approved" });
  record({
    mediaType: "music",
    subjectId: "c",
    outcome: "rejected",
    reasons: [
      { code: "size_above_max", severity: "reject", message: "too large" },
      { code: "language_not_allowed", severity: "reject", message: "wrong language" },
    ],
  });
  record({
    mediaType: "music",
    subjectId: "d",
    outcome: "rejected",
    reasons: [{ code: "size_above_max", severity: "reject", message: "too large" }],
  });
  record({
    mediaType: "tv",
    subjectId: "e",
    outcome: "deferred",
    reasons: [{ code: "delay_not_elapsed", severity: "defer", message: "wait" }],
  });

  const stats = core.decisionStats({ top: 10 });

  assert.equal(stats.total, 5);
  assert.equal(stats.byOutcome.approved, 2);
  assert.equal(stats.byOutcome.rejected, 2);
  assert.equal(stats.byOutcome.deferred, 1);
  assert.equal(stats.byMediaType.tv, 2);
  assert.equal(stats.byMediaType.movie, 1);
  assert.equal(stats.byMediaType.music, 2);

  assert.equal(stats.byGate[0]?.gate, "size_above_max");
  assert.equal(stats.byGate[0]?.count, 2);

  const language = stats.byReasonCode.find((reason) => reason.code === "language_not_allowed");
  assert.equal(language?.count, 1, "a non-primary reason is still counted");
  assert.ok(stats.latestAt !== null);
});

test("a since filter narrows every aggregate", () => {
  core.recordDecision({
    at: "2000-01-01T00:00:00Z",
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "old-1",
    action: "grab",
    outcome: "approved",
  });

  const all = core.decisionStats();
  const recent = core.decisionStats({ since: "2020-01-01T00:00:00Z" });

  assert.equal(all.total, recent.total + 1);
  assert.deepEqual(
    Object.keys(all.byOutcome).sort(),
    Object.keys(recent.byOutcome).sort(),
  );
  assert.equal(recent.since, "2020-01-01T00:00:00Z");
});

test("events are counted and the latest id is reported", () => {
  const before = core.eventStats();
  record({ subjectId: "event-1" });
  const after = core.eventStats();

  assert.equal(after.total, before.total + 1);
  assert.ok(after.latestId !== null);
  assert.ok(after.latestAt !== null);
});

test("system info reports the applied and latest schema", () => {
  const info = core.systemInfo();

  assert.equal(info.latestSchema, core.LATEST_VERSION);
  assert.equal(info.schema, core.LATEST_VERSION);
  assert.equal(info.pending, false);
  assert.equal(info.migrations.length, core.LATEST_VERSION);
  assert.equal(info.migrations[0]?.name, "initial schema");
  assert.ok(info.dbPath.endsWith("app.db"));
});

test("system info reports the SQLite version, and a failed read is null rather than a throw", () => {
  const info = core.systemInfo();
  assert.match(String(info.sqliteVersion), /^\d+\.\d+\.\d+$/);

  // A connection that answers the schema pragma but not the version query is a
  // database the diagnostics should describe, not one they crash on.
  const degradedConnection = {
    prepare(sql: string) {
      if (sql.startsWith("PRAGMA user_version")) {
        return { get: () => ({ user_version: 3 }) };
      }
      throw new Error("this connection cannot answer");
    },
  } as unknown as Parameters<typeof core.systemInfo>[0];

  const degraded = core.systemInfo(degradedConnection);
  assert.equal(degraded.sqliteVersion, null);
  assert.equal(degraded.schema, 3);
});

test("system info marks which shipped migrations this database has applied", () => {
  const current = core.systemInfo();
  assert.ok(current.migrations.every((migration) => migration.applied));

  // A database one version behind is waiting for the rest; the list is still
  // every migration the build ships, so a pending one is visible.
  const behindVersion = core.LATEST_VERSION - 1;
  const behind = {
    prepare(sql: string) {
      if (sql.startsWith("PRAGMA user_version")) {
        return { get: () => ({ user_version: behindVersion }) };
      }
      return { get: () => ({ version: "3.0.0" }) };
    },
  } as unknown as Parameters<typeof core.systemInfo>[0];

  const info = core.systemInfo(behind);
  assert.equal(info.pending, true);
  assert.equal(info.migrations.length, core.LATEST_VERSION);
  assert.deepEqual(
    info.migrations.filter((migration) => migration.applied).map((migration) => migration.version),
    core.MIGRATIONS.filter((migration) => migration.version <= behindVersion).map(
      (migration) => migration.version,
    ),
  );
  assert.ok(info.migrations.filter((migration) => !migration.applied).length > 0);
});
