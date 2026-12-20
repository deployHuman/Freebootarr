/**
 * The product's spine, end to end over HTTP.
 *
 * This spec exists so every later `e2e-*.test.ts` has a working precedent and
 * so the container gate has something to compare against: boot the real app,
 * write through one route, read the effect through another, and reset it. It
 * deliberately asserts persistence, not handler return values — a regression
 * that drops the SQL write but keeps the 200 must fail here.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { callJson, deleteJson, patchJson, postJson, settingValue, startE2eApp, type E2eApp } from "./e2e-support.js";

let app: E2eApp;

before(async () => {
  app = await startE2eApp();
});

after(async () => {
  await app.close();
});

test("health answers the schema version", async () => {
  const response = await callJson(app, "/health");
  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true);
  assert.equal(typeof response.body.schema, "number");
});

test("the feature matrix is served", async () => {
  const response = await callJson(app, "/api/features");
  assert.equal(response.status, 200);
  assert.ok(Array.isArray(response.body.features));
  assert.ok(response.body.features.length > 0);
  assert.ok(response.body.features.every((feature: any) => typeof feature.id === "string"));
});

test("a settings write is visible through a second read", async () => {
  const written = await patchJson(app, "/api/settings", {
    updates: [{ key: "min_score", value: 0.31, note: "e2e surface" }],
  });
  assert.equal(written.status, 200);

  const read = await callJson(app, "/api/settings");
  assert.equal(read.status, 200);
  assert.equal(settingValue(read.body, "min_score"), 0.31);

  const reset = await deleteJson(app, "/api/settings/min_score");
  assert.equal(reset.status, 200);
  assert.equal(settingValue(reset.body, "min_score"), 0.15);
});

test("a decision is recorded and read back from the list", async () => {
  const recorded = await postJson(app, "/api/decisions", {
    mediaType: "movie",
    subjectKind: "feature",
    subjectId: "e2e-surface-1",
    subjectName: "The Surface",
    action: "grab",
    outcome: "approved",
  });
  assert.equal(recorded.status, 201);
  assert.equal(recorded.body.decision.subjectId, "e2e-surface-1");

  const listed = await callJson(app, "/api/decisions?subjectId=e2e-surface-1");
  assert.equal(listed.status, 200);
  assert.equal(listed.body.decisions.length, 1);
  assert.equal(listed.body.decisions[0].outcome, "approved");
});

test("an unknown API route is a 404, not a hang", async () => {
  const response = await callJson(app, "/api/does-not-exist");
  assert.equal(response.status, 404);
});
