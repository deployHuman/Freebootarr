/**
 * Settings as a document over HTTP: export the overrides, reset one, apply the
 * document back, and preview without writing.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { callJson, patchJson, startE2eApp, type E2eApp } from "./e2e-support.js";

let app: E2eApp;

before(async () => {
  app = await startE2eApp();
});

after(async () => {
  await app.close();
});

async function patch(updates: unknown[]): Promise<void> {
  const response = await callJson(app, "/api/settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ updates }),
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
}

async function apply(body: unknown, dryRun = false): Promise<{ status: number; body: any }> {
  return callJson(app, `/api/settings/apply${dryRun ? "?dryRun=true" : ""}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("export, reset and apply move an override round trip", async () => {
  // Deliberately not the default: an override whose value equals the default is
  // removed by the sparse store, which is a different (and correct) case.
  await patch([{ key: "logs.level", value: "warn", note: "e2e" }]);

  const exported = await callJson(app, "/api/settings/export");
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  assert.equal(exported.body.format, "freebootarr.settings");
  assert.equal(exported.body.version, 1);
  assert.equal(exported.body.settings["logs.level"], "warn");

  const reset = await callJson(app, "/api/settings/logs.level", { method: "DELETE" });
  assert.equal(reset.status, 200, JSON.stringify(reset.body));

  const applied = await apply(exported.body);
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.deepEqual(applied.body.applied, ["logs.level"]);

  const readBack = await callJson(app, "/api/settings");
  assert.equal(readBack.body.values.logs.level, "warn");
});

test("the rotation leaves are editable, bounded and reset to their defaults", async () => {
  await patch([
    { key: "logs.file_rotate_days", value: 14 },
    { key: "logs.file_retention_days", value: 60 },
  ]);

  const read = await callJson(app, "/api/settings");
  assert.equal(read.body.values.logs.file_rotate_days, 14);
  assert.equal(read.body.values.logs.file_retention_days, 60);

  const refused = await callJson(app, "/api/settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ updates: [{ key: "logs.file_rotate_days", value: 91 }] }),
  });
  assert.equal(refused.status, 400, JSON.stringify(refused.body));

  for (const key of ["logs.file_rotate_days", "logs.file_retention_days"]) {
    const reset = await callJson(app, `/api/settings/${key}`, { method: "DELETE" });
    assert.equal(reset.status, 200, JSON.stringify(reset.body));
  }
  const after = await callJson(app, "/api/settings");
  assert.equal(after.body.values.logs.file_rotate_days, 7);
  assert.equal(after.body.values.logs.file_retention_days, 30);
});

test("a preview reports the change and writes nothing", async () => {
  const document = {
    format: "freebootarr.settings",
    version: 1,
    settings: { "logs.level": "error" },
  };

  const preview = await apply(document, true);
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.dryRun, true);
  assert.deepEqual(preview.body.changed, ["logs.level"]);
  assert.deepEqual(preview.body.applied, []);

  const readBack = await callJson(app, "/api/settings");
  assert.equal(readBack.body.values.logs.level, "warn", "the preview wrote");
});

test("an unknown key refuses the whole document with its path", async () => {
  const refused = await apply({
    format: "freebootarr.settings",
    version: 1,
    settings: { "logs.level": "error", "not.a.setting": true },
  });
  assert.equal(refused.status, 400, JSON.stringify(refused.body));
  assert.match(JSON.stringify(refused.body.error.details), /not\.a\.setting/);

  const readBack = await callJson(app, "/api/settings");
  assert.equal(readBack.body.values.logs.level, "warn", "a refused batch wrote a sibling");
});

test("write-only settings stay out of reads, exports, previews and history while remaining editable", async () => {
  const key = "notifications.webhook_url";
  const original = "https://hooks.example.test/private/e2e-one-path?token=e2e-one-query";
  const replacement = "https://hooks.example.test/private/e2e-two-path?token=e2e-two-query";
  const noSecret = (body: unknown): void => {
    assert.doesNotMatch(JSON.stringify(body), /e2e-(one|two)-(path|query)/);
  };

  const patched = await patchJson(app, "/api/settings", {
    updates: [{ key, value: original, note: original }],
  });
  assert.equal(patched.status, 200);
  noSecret(patched.body);
  const read = await callJson(app, "/api/settings");
  noSecret(read.body);
  const entry = read.body.settings.find((item: { key: string }) => item.key === key);
  assert.equal(entry.writeOnly, true);
  assert.equal(entry.isOverride, true);
  assert.equal(entry.value, null);
  assert.equal(read.body.values.notifications.webhook_url, "");
  assert.equal(app.core.effectiveSettings().notifications.webhook_url, original);

  const exported = await callJson(app, "/api/settings/export");
  assert.equal(exported.status, 200);
  noSecret(exported.body);
  assert.equal(Object.hasOwn(exported.body.settings, key), false);
  assert.equal(exported.body.settings["logs.level"], "warn");
  assert.equal((await apply(exported.body)).status, 200);
  assert.equal(app.core.effectiveSettings().notifications.webhook_url, original);

  const legacyDocument = { format: "freebootarr.settings", version: 1, settings: { [key]: replacement } };
  const preview = await apply(legacyDocument, true);
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.body.changed, [key]);
  assert.deepEqual(preview.body.applied, []);
  noSecret(preview.body);
  assert.equal(app.core.effectiveSettings().notifications.webhook_url, original);

  const applied = await apply(legacyDocument);
  assert.equal(applied.status, 200);
  noSecret(applied.body);
  assert.equal(app.core.effectiveSettings().notifications.webhook_url, replacement);
  const reset = await callJson(app, `/api/settings/${key}`, { method: "DELETE" });
  assert.equal(reset.status, 200);
  noSecret(reset.body);
  assert.equal(app.core.effectiveSettings().notifications.webhook_url, "");

  const history = await callJson(app, `/api/settings/history?key=${key}`);
  assert.equal(history.status, 200);
  noSecret(history.body);
  assert.deepEqual(
    history.body.changes.map((change: { before: unknown; after: unknown; note: unknown }) =>
      [change.before, change.after, change.note]),
    [[null, "", null], [null, null, null], ["", null, null]],
  );
});
