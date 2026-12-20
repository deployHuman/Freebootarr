/**
 * The generated job settings are the control plane over HTTP.
 *
 * A PATCH must change what the existing scheduler reports and what it arms;
 * the run history route is untouched. This is the integration a unit test of
 * `configure()` cannot prove: the app's settings write has to call the same
 * scheduler instance the jobs route reads.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import {
  callJson,
  deleteJson,
  patchJson,
  postJson,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

let app: E2eApp;

before(async () => {
  app = await startE2eApp();
});

after(async () => {
  await callJson(app, "/api/jobs/stop", { method: "POST", body: "{}" });
  await app.close();
});

function job(body: any, id: string): any {
  const found = (body?.jobs as any[] | undefined)?.find((candidate) => candidate.id === id);
  assert.ok(found, `GET /api/jobs should report ${id}`);
  return found;
}

test("PATCH /api/settings disables and re-enables a job on the running scheduler", async () => {
  const initial = await callJson(app, "/api/jobs");
  assert.equal(initial.status, 200);
  const before = job(initial.body, "music-discovery");
  assert.equal(before.enabled, true);
  assert.equal(before.settings.enabled, "jobs.music_discovery_enabled");

  const disabled = await patchJson(app, "/api/settings", {
    updates: [{ key: "jobs.music_discovery_enabled", value: false }],
  });
  assert.equal(disabled.status, 200, JSON.stringify(disabled.body));
  assert.deepEqual(disabled.body.changed, ["jobs.music_discovery_enabled"]);

  const stopped = await callJson(app, "/api/jobs");
  assert.equal(job(stopped.body, "music-discovery").enabled, false);
  assert.equal(job(stopped.body, "music-discovery").nextDue, null);

  const started = await postJson(app, "/api/jobs/start", {});
  assert.equal(started.status, 200);
  assert.equal(started.body.running, true);
  assert.equal(job(started.body, "music-discovery").nextDue, null, "a disabled job arms no slot");
  assert.equal(typeof job(started.body, "import-poll").nextDue, "string");

  const off = await postJson(app, "/api/jobs/stop", {});
  assert.equal(off.status, 200);
  assert.equal(off.body.running, false);
  assert.equal(typeof off.body.stoppedAt, "string");

  const reset = await deleteJson(app, "/api/settings/jobs.music_discovery_enabled");
  assert.equal(reset.status, 200);
  const enabled = await callJson(app, "/api/jobs");
  assert.equal(job(enabled.body, "music-discovery").enabled, true);
});

test("a cadence change reaches the scheduler and is reset by deleting the override", async () => {
  const intervalKey = job((await callJson(app, "/api/jobs")).body, "import-poll").settings
    .intervalSeconds;
  assert.equal(intervalKey, "jobs.import_poll_interval_seconds");

  const changed = await patchJson(app, "/api/settings", {
    updates: [{ key: intervalKey, value: 45 }],
  });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.equal(job((await callJson(app, "/api/jobs")).body, "import-poll").schedule.everyMs, 45_000);

  const reset = await deleteJson(app, `/api/settings/${intervalKey}`);
  assert.equal(reset.status, 200);
  assert.equal(job((await callJson(app, "/api/jobs")).body, "import-poll").schedule.everyMs, 60_000);
});
