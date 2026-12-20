import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { callJson, postJson, startE2eApp } from "./e2e-support.js";

test("applying a reviewed import refuses changed bytes and accepts the renewed preview", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  const downloadRoot = path.join(app.stateDir, "download");
  const libraryRoot = path.join(app.stateDir, "library");
  await fs.mkdir(downloadRoot);
  await fs.mkdir(libraryRoot);
  const file = "01 - Track.flac";
  const source = path.join(downloadRoot, file);
  await fs.writeFile(source, "first contents");
  const decision = app.core.recordDecision({
    mediaType: "music",
    subjectKind: "release",
    subjectId: "preview-fixture",
    subjectName: "Test album",
    action: "import",
    outcome: "approved",
  });
  const body = { downloadRoot, libraryRoot, files: [{ relativeName: file }], decisionId: decision.id };
  const preview = await postJson(app, "/api/import/plan", body);
  assert.equal(preview.status, 200);
  assert.match(preview.body.planToken, /^[a-f0-9]{64}$/);
  await fs.writeFile(source, "changed contents (now longer)");
  const stale = await postJson(app, "/api/import", { ...body, apply: true, planToken: preview.body.planToken });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, "plan-changed");
  assert.deepEqual(await fs.readdir(libraryRoot), []);
  assert.ok((await callJson(app, "/api/events?type=import.refused")).body.events
    .some((event: { payload: { code: string } }) => event.payload.code === "plan-changed"));

  const renewed = await postJson(app, "/api/import/plan", body);
  assert.equal(renewed.status, 200);
  assert.notEqual(renewed.body.planToken, preview.body.planToken);
  const apply = await postJson(app, "/api/import", { ...body, apply: true, planToken: renewed.body.planToken });
  assert.equal(apply.status, 200, JSON.stringify(apply.body));
  assert.equal(apply.body.importState, "committed");
  assert.equal((await callJson(app, "/api/library")).body.entries[0].decisionId, decision.id);
  assert.equal(await fs.readFile(path.join(libraryRoot, file), "utf8"), "changed contents (now longer)");
});
