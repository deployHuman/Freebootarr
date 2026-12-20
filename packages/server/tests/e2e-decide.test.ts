/**
 * The comparator rulebook over HTTP.
 *
 * `GET /api/decide/comparator` publishes `COMPARATOR_STEPS` as data so a
 * decision record can name the step that decided it. There is no HTTP route
 * that takes two candidates — `compareAssessments` and `assessAll` are core
 * exports (recorded as `core-only` in the CLI contract) — so this
 * spec pins what the route actually is: the engine's order, in the engine's
 * order, with the identity tie-break last. A hand-written copy would pass a
 * shape check on the day it was written and drift the first time a step moved;
 * comparing against `app.core.COMPARATOR_STEPS` is the point.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { callJson, startE2eApp, type E2eApp } from "./e2e-support.js";

let app: E2eApp;

before(async () => {
  app = await startE2eApp();
});

after(async () => {
  await app.close();
});

test("the published steps are the engine's order, indexed and unique", async () => {
  const answer = await callJson(app, "/api/decide/comparator");
  assert.equal(answer.status, 200, JSON.stringify(answer.body));

  const steps = answer.body.steps as { index: number; step: string }[];
  assert.deepEqual(
    steps.map((entry) => entry.step),
    [...app.core.COMPARATOR_STEPS],
  );
  assert.deepEqual(
    steps.map((entry) => entry.index),
    steps.map((_, index) => index),
    "an index is its position; the route cannot reorder without lying",
  );
  assert.equal(new Set(steps.map((entry) => entry.step)).size, steps.length);
  assert.equal(steps[0]?.step, "quality", "the first step decides unless it ties");
  assert.equal(steps[steps.length - 1]?.step, "id", "identity is the final tie-break");
  assert.match(String(answer.body.note), /Earlier steps win/);
});

test("the route refuses a comparison and an unknown verb with the same envelope", async () => {
  // The comparator is read-only; there is no candidate payload to post.
  const posted = await callJson(app, "/api/decide/comparator", { method: "POST" });
  assert.equal(posted.status, 405, JSON.stringify(posted.body));
  assert.equal(posted.headers.get("allow"), "GET");
  assert.match(String(posted.body.error.message), /not allowed/);

  const unknown = await callJson(app, "/api/decide/compare");
  assert.equal(unknown.status, 404, JSON.stringify(unknown.body));
  assert.equal(unknown.body.error.message, "not found");
});
