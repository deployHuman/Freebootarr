import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-events-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type EventsModule = typeof import("../src/events/index.js");
type EventCleanupModule = typeof import("../src/events/cleanup.js");
type SettingsModule = typeof import("../src/settings.js");
type DecisionsModule = typeof import("../src/decisions.js");
type DbModule = typeof import("../src/db.js");
type MigrationsModule = typeof import("../src/migrations.js");

let appendEvent: EventsModule["appendEvent"];
let listEvents: EventsModule["listEvents"];
let eventRetentionStats: EventCleanupModule["eventRetentionStats"];
let pruneEvents: EventCleanupModule["pruneEvents"];
let writeSettings: SettingsModule["writeSettings"];
let resetSetting: SettingsModule["resetSetting"];
let recordDecision: DecisionsModule["recordDecision"];
let db: DbModule["db"];
let tx: DbModule["tx"];
let closeDb: DbModule["closeDb"];
let migrate: MigrationsModule["migrate"];

before(async () => {
  ({ migrate } = await import("../src/migrations.js"));
  migrate();
  ({ appendEvent, listEvents } = await import("../src/events/index.js"));
  ({ eventRetentionStats, pruneEvents } = await import("../src/events/cleanup.js"));
  ({ writeSettings, resetSetting } = await import("../src/settings.js"));
  ({ recordDecision } = await import("../src/decisions.js"));
  ({ db, tx, closeDb } = await import("../src/db.js"));
});

after(() => {
  closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function clearEvents(): void {
  const trigger = db()
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'events_append_only_delete'")
    .get() as { sql: string };
  db().exec("DROP TRIGGER events_append_only_delete");
  try {
    db().exec("DELETE FROM events");
  } finally {
    db().exec(trigger.sql);
  }
}

test("an event is stored and the payload defaults to an object", () => {
  const event = appendEvent({ type: "events.default", actor: "ui:test" });
  assert.ok(event.id > 0);
  assert.deepEqual(event.payload, {});
  assert.match(event.at, /^\d{4}-\d{2}-\d{2}T/);

  const [stored] = listEvents({ type: "events.default" });
  assert.equal(stored?.id, event.id);
  assert.equal(stored?.actor, "ui:test");
  assert.deepEqual(stored?.payload, {});
});

test("listEvents is newest-first and filters by type, media, subject, run and cursor", () => {
  const first = appendEvent({
    type: "events.filter",
    actor: "cli:test",
    mediaType: "music",
    subjectKind: "album",
    subjectId: "album-1",
    runId: "run-a",
    payload: { n: 1 },
  });
  const second = appendEvent({
    type: "events.filter",
    actor: "cli:test",
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "movie-1",
    runId: "run-b",
    payload: { n: 2 },
  });

  const all = listEvents({ type: "events.filter" });
  assert.deepEqual(all.map((event) => event.id), [second.id, first.id]);

  assert.deepEqual(
    listEvents({ type: "events.filter", mediaType: "music" }).map((event) => event.id),
    [first.id],
  );
  assert.deepEqual(
    listEvents({ type: "events.filter", subjectId: "movie-1" }).map((event) => event.id),
    [second.id],
  );
  assert.deepEqual(
    listEvents({ type: "events.filter", runId: "run-a" }).map((event) => event.id),
    [first.id],
  );
  assert.deepEqual(
    listEvents({ type: "events.filter", afterId: first.id }).map((event) => event.id),
    [second.id],
  );
  assert.equal(listEvents({ type: "events.filter", limit: 1 }).length, 1);
});

test("listEvents filters by event class and decision payload fields", () => {
  const rejected = appendEvent({
    type: "decision.recorded",
    actor: "core:decisions",
    mediaType: "music",
    subjectKind: "release",
    subjectId: "class-rejected",
    payload: {
      outcome: "rejected",
      gate: "quality_unknown",
      reasons: [{ code: "language_not_allowed", severity: "reject", message: "wrong language" }],
      release: { identity: "hash-a" },
    },
  });
  const deferred = appendEvent({
    type: "decision.recorded",
    actor: "core:decisions",
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "class-deferred",
    payload: {
      outcome: "deferred",
      gate: "source_cap",
      reasons: [{ code: "source_cap", severity: "defer", message: "source cap" }],
      release: { identity: "hash-b" },
    },
  });
  const discovered = appendEvent({
    type: "discover.want.applied",
    actor: "core:discover",
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "class-discovered",
    payload: {},
  });
  const job = appendEvent({ type: "job.failed", actor: "core:jobs", payload: {} });

  const decisions = listEvents({ eventClass: "decisions" }).map((event) => event.id);
  assert.ok(decisions.includes(rejected.id));
  assert.ok(decisions.includes(deferred.id));
  assert.ok(decisions.includes(discovered.id));
  assert.equal(decisions.includes(job.id), false);

  assert.deepEqual(listEvents({ eventClass: "jobs" }).map((event) => event.id), [job.id]);
  assert.deepEqual(
    listEvents({ eventClass: "decisions", outcome: "rejected" }).map((event) => event.id),
    [rejected.id],
  );
  assert.deepEqual(
    listEvents({ eventClass: "decisions", gate: "source_cap" }).map((event) => event.id),
    [deferred.id],
  );
  assert.deepEqual(
    listEvents({ eventClass: "decisions", reasonCode: "language_not_allowed" }).map((event) => event.id),
    [rejected.id],
  );
  assert.deepEqual(
    listEvents({ eventClass: "decisions", releaseIdentity: "hash-b" }).map((event) => event.id),
    [deferred.id],
  );

  const unknownArea = appendEvent({ type: "custom.happened", actor: "ui:test", payload: {} });
  assert.ok(
    listEvents({ eventClass: "system" }).some((event) => event.id === unknownArea.id),
    "an unmapped area falls into the system class",
  );

  assert.throws(
    () => listEvents({ eventClass: "nope" as never }),
    /eventClass is not a known class/,
  );
  assert.throws(() => listEvents({ outcome: "nope" as never }), /outcome is not a known outcome/);
  assert.throws(() => listEvents({ gate: "nope" as never }), /gate is not a known gate/);
  assert.throws(
    () => listEvents({ reasonCode: "nope" as never }),
    /reasonCode is not a known gate/,
  );
});

test("the database refuses to update or delete an event", () => {
  const event = appendEvent({ type: "events.append-only", actor: "ui:test" });

  assert.throws(
    () => db().prepare("UPDATE events SET actor = 'tampered' WHERE id = ?").run(event.id),
    /append-only/i,
  );
  assert.throws(
    () => db().prepare("DELETE FROM events WHERE id = ?").run(event.id),
    /append-only/i,
  );

  const [stored] = listEvents({ type: "events.append-only" });
  assert.equal(stored?.actor, "ui:test");
});

test("an event appended inside a transaction rolls back with it", () => {
  assert.throws(
    () =>
      tx(() => {
        appendEvent({ type: "events.rollback", actor: "cli:test", payload: { doomed: true } });
        throw new Error("rollback please");
      }),
    /rollback please/,
  );

  assert.equal(listEvents({ type: "events.rollback" }).length, 0);
});

test("an event appended in an outer transaction commits with it", () => {
  const event = tx(() =>
    appendEvent({ type: "events.outer-commit", actor: "cli:test", payload: { kept: true } }),
  );

  const [stored] = listEvents({ type: "events.outer-commit" });
  assert.equal(stored?.id, event.id);
  assert.deepEqual(stored?.payload, { kept: true });
});

test("invalid events are refused before touching the table", () => {
  assert.throws(() => appendEvent({ type: "", actor: "ui:test" }), /type/i);
  assert.throws(() => appendEvent({ type: "events.bad", actor: "   " }), /actor/i);
  assert.throws(
    () =>
      appendEvent({
        type: "events.bad",
        actor: "ui:test",
        payload: [] as unknown as Record<string, unknown>,
      }),
    /payload/i,
  );
  assert.throws(
    () =>
      appendEvent({
        type: "events.bad",
        actor: "ui:test",
        mediaType: "book" as never,
      }),
    /mediaType/i,
  );

  assert.equal(listEvents({ type: "events.bad" }).length, 0);
});

test("eventRetentionStats measures expired rows against events.retention_days", () => {
  const now = Date.parse("2026-12-16T12:00:00.000Z");
  clearEvents();

  const old = appendEvent({
    type: "decision.recorded",
    actor: "test:retention",
    at: "2026-01-01T00:00:00.000Z",
    payload: {},
  });
  const recent = appendEvent({
    type: "job.failed",
    actor: "test:retention",
    at: "2026-12-01T00:00:00.000Z",
    payload: {},
  });

  const stats = eventRetentionStats(now);
  assert.equal(stats.retentionDays, 120);
  assert.equal(stats.cutoff, "2026-08-18T12:00:00.000Z");
  assert.equal(stats.total, 2);
  assert.equal(stats.expired, 1);
  assert.equal(stats.oldestAt, old.at);
  assert.equal(stats.newestAt, recent.at);
  assert.deepEqual(stats.expiredByClass, [{ eventClass: "decisions", count: 1 }]);
  assert.deepEqual(stats.byClass, [
    { eventClass: "decisions", count: 1 },
    { eventClass: "jobs", count: 1 },
  ]);

  assert.equal(
    writeSettings([{ key: "events.retention_days", value: 0 }], "test:retention").ok,
    true,
  );
  const disabled = eventRetentionStats(now);
  assert.equal(disabled.retentionDays, 0);
  assert.equal(disabled.cutoff, null);
  assert.equal(disabled.expired, 0);
  assert.deepEqual(disabled.expiredByClass, []);
  assert.equal(resetSetting("events.retention_days", "test:retention"), true);
});

test("pruneEvents previews without deleting, applies once, and restores the append-only trigger", () => {
  const now = Date.parse("2026-12-16T12:00:00.000Z");
  clearEvents();
  const old = appendEvent({
    type: "wanted.added",
    actor: "test:retention",
    at: "2026-01-02T00:00:00.000Z",
    payload: {},
  });
  const recent = appendEvent({
    type: "wanted.added",
    actor: "test:retention",
    at: "2026-12-02T00:00:00.000Z",
    payload: {},
  });

  const preview = pruneEvents({ scope: "retention", now });
  assert.equal(preview.dryRun, true);
  assert.equal(preview.matched, 1);
  assert.equal(preview.deleted, 0);
  assert.equal(preview.remaining, 1);
  assert.equal(preview.markerEventId, null);
  assert.equal(preview.oldestAt, old.at);
  assert.equal(preview.newestAt, old.at);
  assert.equal(listEvents({ type: "wanted.added" }).length, 2, "a preview deletes nothing");

  const applied = pruneEvents({ scope: "retention", dryRun: false, actor: "test:pruner", now });
  assert.equal(applied.dryRun, false);
  assert.equal(applied.matched, 1);
  assert.equal(applied.deleted, 1);
  assert.equal(applied.remaining, 1);
  assert.ok(applied.markerEventId !== null);
  assert.deepEqual(
    listEvents({ type: "wanted.added" }).map((event) => event.id),
    [recent.id],
  );

  const [marker] = listEvents({ type: "events.pruned" });
  assert.equal(marker?.id, applied.markerEventId);
  assert.equal(marker?.actor, "test:pruner");
  assert.equal(marker?.payload.deleted, 1);
  assert.equal(marker?.payload.scope, "retention");
  assert.equal(marker?.payload.remaining, 1);

  assert.throws(
    () => db().prepare("DELETE FROM events WHERE id = ?").run(recent.id),
    /append-only/i,
    "the delete trigger is back after an applied prune",
  );
});

test("pruneEvents with scope before cuts at an explicit instant and narrows by class", () => {
  const now = Date.parse("2026-12-16T12:00:00.000Z");
  clearEvents();
  appendEvent({
    type: "job.failed",
    actor: "test:retention",
    at: "2026-10-01T00:00:00.000Z",
    payload: {},
  });
  appendEvent({
    type: "wanted.added",
    actor: "test:retention",
    at: "2026-10-01T00:00:00.000Z",
    payload: {},
  });
  appendEvent({
    type: "job.failed",
    actor: "test:retention",
    at: "2026-11-01T00:00:00.000Z",
    payload: {},
  });

  const preview = pruneEvents({
    scope: "before",
    before: "2026-10-15T00:00:00.000Z",
    eventClass: "jobs",
    now,
  });
  assert.equal(preview.cutoff, "2026-10-15T00:00:00.000Z");
  assert.equal(preview.eventClass, "jobs");
  assert.equal(preview.matched, 1);
  assert.deepEqual(preview.byClass, [{ eventClass: "jobs", count: 1 }]);

  const applied = pruneEvents({
    scope: "before",
    before: "2026-10-15T00:00:00.000Z",
    eventClass: "jobs",
    dryRun: false,
    now,
  });
  assert.equal(applied.deleted, 1);
  assert.equal(listEvents({ type: "job.failed" }).length, 1);
  assert.equal(listEvents({ type: "wanted.added" }).length, 1, "other classes stay untouched");

  assert.throws(() => pruneEvents({ scope: "before", now }), /before is required/i);
  assert.throws(
    () => pruneEvents({ scope: "before", before: "not-a-date", now }),
    /ISO 8601/i,
  );
  assert.throws(
    () => pruneEvents({ scope: "before", before: "2027-01-01T00:00:00.000Z", now }),
    /future/i,
  );
  assert.throws(
    () => pruneEvents({ scope: "retention", eventClass: "nope" as never, now }),
    /eventClass/i,
  );
});

test("pruneEvents scope all needs the typed confirmation and leaves decisions untouched", () => {
  const now = Date.parse("2026-12-16T12:00:00.000Z");
  clearEvents();
  appendEvent({ type: "jobs.one", actor: "test:retention", payload: {} });
  appendEvent({ type: "wanted.two", actor: "test:retention", payload: {} });
  const decision = recordDecision({
    mediaType: "music",
    subjectKind: "release",
    subjectId: "retention-subject",
    subjectName: "Retention subject",
    action: "search",
    outcome: "published",
  });

  assert.throws(
    () => pruneEvents({ scope: "all", dryRun: false, now }),
    /DELETE ALL EVENTS/,
  );
  assert.equal(listEvents().length, 3, "a refused wipe deletes nothing");

  const applied = pruneEvents({
    scope: "all",
    dryRun: false,
    confirm: "DELETE ALL EVENTS",
    actor: "test:pruner",
    now,
  });
  assert.equal(applied.matched, 3);
  assert.equal(applied.deleted, 3);
  assert.equal(applied.remaining, 0);
  const left = listEvents();
  assert.equal(left.length, 1);
  assert.equal(left[0]?.type, "events.pruned");
  assert.equal(left[0]?.payload.scope, "all");

  const row = db().prepare("SELECT COUNT(*) AS count FROM decisions WHERE id = ?").get(decision.id) as {
    count: number;
  };
  assert.equal(Number(row.count), 1, "decisions are never pruned");
});
