/**
 * A successful job tick is ordinary operational history, not a permanent event.
 * The run store records it; the append-only `events` table must not grow with
 * every no-op poll.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { callJson, postJson, startE2eApp, type E2eApp } from "./e2e-support.js";

let app: E2eApp;

before(async () => {
  app = await startE2eApp();
});

after(async () => {
  await app.close();
});

test("a successful job run stays in the run history without appending an event", async () => {
  const before = await callJson(app, "/api/overview");
  assert.equal(before.status, 200, JSON.stringify(before.body));
  const eventsBefore = before.body.events.total as number;

  const ran = await postJson(app, "/api/jobs/cleanup/run", {});
  assert.equal(ran.status, 200, JSON.stringify(ran.body));
  assert.equal(ran.body.run.status, "ok");

  const after = await callJson(app, "/api/overview");
  assert.equal(after.status, 200, JSON.stringify(after.body));
  assert.equal(after.body.events.total, eventsBefore, "a successful run appended an event");

  const runs = await callJson(app, "/api/jobs/runs?jobId=cleanup");
  assert.equal(runs.status, 200, JSON.stringify(runs.body));
  assert.equal(runs.body.runs[0]?.id, ran.body.run.id, "the run is still in the run history");
  assert.equal(runs.body.runs[0]?.status, "ok");
});
