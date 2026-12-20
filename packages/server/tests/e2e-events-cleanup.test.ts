/**
 * Event log retention over HTTP: cleanup stats, previewed/applied scope
 * pruning, typed confirmation for a full wipe, the append-only trigger staying
 * in place, decisions remaining untouched, and the weekly job handler.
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

const DAY = 86_400_000;

let app: E2eApp;

before(async () => {
  app = await startE2eApp();
});

after(async () => {
  await app.close();
});

function daysAgo(days: number): string {
  return new Date(Date.now() - days * DAY).toISOString();
}

function seed(type: string, at: string, payload: Record<string, unknown> = {}): number {
  return app.core.appendEvent({ type, actor: "e2e:seed", at, payload }).id;
}

test("event retention stats, preview, validation and the append-only trigger", async () => {
  const oldDecision = seed("decision.recorded", daysAgo(200), { outcome: "rejected" });
  const oldJob = seed("job.failed", daysAgo(150));
  const recent = seed("wanted.added", daysAgo(10));
  const decision = app.core.recordDecision({
    mediaType: "music",
    subjectKind: "release",
    subjectId: "e2e-cleanup-subject",
    subjectName: "Cleanup subject",
    action: "search",
    outcome: "published",
  });

  const stats = await callJson(app, "/api/events/cleanup");
  assert.equal(stats.status, 200, JSON.stringify(stats.body));
  assert.equal(stats.body.retentionDays, 120);
  assert.ok(typeof stats.body.cutoff === "string");
  assert.ok(stats.body.total >= 4);
  assert.equal(stats.body.expired, 2);
  assert.deepEqual(
    [...stats.body.expiredByClass].sort((a: any, b: any) => a.eventClass.localeCompare(b.eventClass)),
    [
      { eventClass: "decisions", count: 1 },
      { eventClass: "jobs", count: 1 },
    ],
  );
  assert.ok(stats.body.byClass.some((entry: any) => entry.eventClass === "wanted"));

  const preview = await postJson(app, "/api/events/prune", { scope: "retention", dryRun: true });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.dryRun, true);
  assert.equal(preview.body.matched, 2);
  assert.equal(preview.body.deleted, 0);
  assert.equal(preview.body.markerEventId, null);
  assert.equal(
    app.core.listEvents({ type: "job.failed" }).some((event) => event.id === oldJob),
    true,
    "a preview deletes nothing",
  );

  for (const body of [
    { scope: "nope" },
    { scope: "before" },
    { scope: "before", before: "not-a-date" },
    { scope: "retention", eventClass: "nope" },
    { scope: "all", dryRun: false },
  ]) {
    const refused = await postJson(app, "/api/events/prune", body);
    assert.equal(refused.status, 400, `${JSON.stringify(body)}: ${JSON.stringify(refused.body)}`);
  }

  const applied = await postJson(app, "/api/events/prune", { scope: "retention", dryRun: false });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.deleted, 2);
  assert.equal(applied.body.matched, 2);
  assert.ok(applied.body.markerEventId !== null);
  assert.equal(
    app.core.listEvents({ type: "job.failed" }).some((event) => event.id === oldJob),
    false,
  );
  assert.equal(
    app.core.listEvents({ type: "decision.recorded" }).some((event) => event.id === oldDecision),
    false,
  );
  assert.ok(app.core.getDecision(decision.id), "the decision row survives an event prune");
  const marker = app.core.listEvents({ type: "events.pruned" })[0];
  assert.equal(marker?.id, applied.body.markerEventId);
  assert.equal(marker?.actor, "ui:local");
  assert.equal(
    app.core.listEvents({ type: "wanted.added" }).some((event) => event.id === recent),
    true,
  );

  const trigger = app.core.db()
    .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'events_append_only_delete'")
    .get() as { name: string } | undefined;
  assert.equal(trigger?.name, "events_append_only_delete");
  assert.throws(
    () => app.core.db().prepare("DELETE FROM events WHERE id = ?").run(recent),
    /append-only/i,
  );

  const disabled = await patchJson(app, "/api/settings", {
    updates: [{ key: "events.retention_days", value: 0 }],
  });
  assert.equal(disabled.status, 200, JSON.stringify(disabled.body));
  const off = await callJson(app, "/api/events/cleanup");
  assert.equal(off.status, 200);
  assert.equal(off.body.retentionDays, 0);
  assert.equal(off.body.cutoff, null);
  assert.equal(off.body.expired, 0);
  const noop = await postJson(app, "/api/events/prune", { scope: "retention", dryRun: false });
  assert.equal(noop.status, 200);
  assert.equal(noop.body.matched, 0);
  assert.equal(noop.body.deleted, 0);
  const reset = await callJson(app, "/api/settings/events.retention_days", { method: "DELETE" });
  assert.equal(reset.status, 200, JSON.stringify(reset.body));
});

test("scope before narrows by class and scope all needs the typed confirmation", async () => {
  const oldJob = seed("job.failed", daysAgo(60));
  const oldWanted = seed("wanted.added", daysAgo(60));
  const keepJob = seed("job.failed", daysAgo(5));

  const cut = new Date(Date.now() - 30 * DAY).toISOString();
  const preview = await postJson(app, "/api/events/prune", {
    scope: "before",
    before: cut,
    eventClass: "jobs",
    dryRun: true,
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.cutoff, cut);
  assert.equal(preview.body.eventClass, "jobs");
  assert.equal(preview.body.matched, 1);
  assert.deepEqual(preview.body.byClass, [{ eventClass: "jobs", count: 1 }]);

  const applied = await postJson(app, "/api/events/prune", {
    scope: "before",
    before: cut,
    eventClass: "jobs",
    dryRun: false,
  });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.deleted, 1);
  assert.equal(app.core.listEvents({ type: "job.failed" }).some((event) => event.id === oldJob), false);
  assert.equal(app.core.listEvents({ type: "wanted.added" }).some((event) => event.id === oldWanted), true);
  assert.equal(app.core.listEvents({ type: "job.failed" }).some((event) => event.id === keepJob), true);

  const allPreview = await postJson(app, "/api/events/prune", { scope: "all", dryRun: true });
  assert.equal(allPreview.status, 200, JSON.stringify(allPreview.body));
  assert.ok(allPreview.body.matched > 0);
  const refused = await postJson(app, "/api/events/prune", { scope: "all", dryRun: false });
  assert.equal(refused.status, 400, JSON.stringify(refused.body));
  assert.equal(refused.body.error?.details?.code, "confirmation-required");
  assert.ok(app.core.listEvents().length > 0, "a refused wipe deletes nothing");

  const decisionsBefore = app.core.decisionStats().total;
  const wiped = await postJson(app, "/api/events/prune", {
    scope: "all",
    dryRun: false,
    confirm: "DELETE ALL EVENTS",
  });
  assert.equal(wiped.status, 200, JSON.stringify(wiped.body));
  assert.equal(wiped.body.deleted, wiped.body.matched);
  assert.equal(wiped.body.remaining, 0);
  const left = app.core.listEvents();
  assert.equal(left.length, 1);
  assert.equal(left[0]?.type, "events.pruned");
  assert.equal(app.core.decisionStats().total, decisionsBefore, "decisions are never pruned");
});

test("the weekly job is listed with its cron schedule and applies the retention window", async () => {
  seed("job.failed", daysAgo(200));
  const database = app.core.db();
  database.exec(`
    INSERT INTO library_scans (id, state, started_at_ms, finished_at_ms, roots_json, media_types_json)
    VALUES ('old','done',0,1,'[]','[]'), ('active','running',0,NULL,'[]','[]'),
           ('pinned','done',0,1,'[]','[]');
    INSERT INTO library_scan_items (scan_id,path,media_type,size_bytes,dev,ino,mtime_ns,confidence,action,reason,facts_json)
    SELECT id, '/a', 'music', 1, 1, 1, 1, 'unmatched', 'none', 'test', '{}' FROM library_scans;
    INSERT INTO library_tag_writes (run_id,scan_id,item_id,path,backup_path,changes_json,outcome,at_ms)
    SELECT 'run',scan_id,id,path,'/backup','[]','written',1 FROM library_scan_items WHERE scan_id='pinned';
  `);
  const jobs = await callJson(app, "/api/jobs");
  assert.equal(jobs.status, 200, JSON.stringify(jobs.body));
  const job = jobs.body.jobs.find((entry: any) => entry.id === "events-retention");
  assert.ok(job, JSON.stringify(jobs.body.jobs.map((entry: any) => entry.id)));
  assert.equal(job.schedule.kind, "cron");
  assert.equal(job.schedule.cron, "0 4 * * 0");
  assert.equal(job.settings.enabled, "jobs.events_retention_enabled");
  assert.equal(job.settings.intervalSeconds, null);

  const ran = await postJson(app, "/api/jobs/events-retention/run", {});
  assert.equal(ran.status, 200, JSON.stringify(ran.body));
  assert.equal(ran.body.run.status, "ok");
  assert.equal(ran.body.run.summary.wired, true);
  assert.ok(ran.body.run.summary.deleted >= 1);
  assert.equal(ran.body.run.summary.retentionDays, 120);
  assert.equal(ran.body.run.summary.historyDeleted.scans, 1);
  assert.deepEqual(database.prepare("SELECT scan_id FROM library_scan_items ORDER BY scan_id").all()
    .map(row => row.scan_id), ["active", "pinned"]);
  assert.equal(database.prepare("PRAGMA foreign_key_check").get(), undefined);

  const after = await callJson(app, "/api/events/cleanup");
  assert.equal(after.status, 200);
  assert.equal(after.body.expired, 0);
  database.exec(`INSERT INTO metadata_refresh_runs(id, state, started_at_ms, finished_at_ms)
    VALUES ('expired','done',0,1)`);
  const again = await postJson(app, "/api/jobs/events-retention/run", {});
  assert.equal(again.body.run.summary.deleted, 0);
  assert.equal(again.body.run.summary.historyDeleted.metadataRuns, 1);
  assert.equal(database.prepare("SELECT 1 FROM metadata_refresh_runs WHERE id='expired'").get(), undefined);
});
