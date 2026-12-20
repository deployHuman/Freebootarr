/**
 * Encryption at rest over HTTP: one key, two stores, one fingerprint.
 *
 * The shared harness points the state directory at a fresh temporary path, so
 * the key file, the database and the archived keys in this spec are the
 * process's own. No spec here touches the network: the provider row is written,
 * never tested.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  callJson,
  patchJson,
  postJson,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

const TMDB_PLAINTEXT = "test-tmdb-key-must-not-reach-the-database";
const QBIT_PASSWORD = "test-qbit-password-must-not-reach-the-database";

let app: E2eApp;

before(async () => {
  app = await startE2eApp();
});

after(async () => {
  await app.close();
});

function expectNoPlaintext(body: unknown): void {
  assert.doesNotMatch(JSON.stringify(body), /test-tmdb-key|test-qbit-password/);
}

async function status(): Promise<any> {
  const reply = await callJson(app, "/api/security/encryption");
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  expectNoPlaintext(reply.body);
  return reply.body;
}

test("a fresh install has no key until something needs one, and reports no secrets", async () => {
  const before = await status();
  assert.equal(before.coverage.sealed, 0);
  assert.equal(before.coverage.plaintext, 0);
  assert.equal(before.key.source, "file");
  assert.equal(before.key.keyFile, null, "no key file exists before the first sealed write");
  assert.equal(before.rotation.allowed, true);

  // Reading is not a reason to create a key.
  assert.equal(fs.existsSync(path.join(app.stateDir, "provider-secrets.key")), false);
});

test("a settings credential and a provider secret are sealed, masked and live without a restart", async () => {
  const written = await patchJson(app, "/api/settings", {
    updates: [{ key: "lookups.tmdb_api_key", value: TMDB_PLAINTEXT, note: "set from /setup" }],
  });
  assert.equal(written.status, 200, JSON.stringify(written.body));
  expectNoPlaintext(written.body);

  const created = await postJson(app, "/api/providers", {
    id: "qbt-encryption",
    kind: "download-client",
    implementation: "qbittorrent",
    name: "Download client",
    settings: { baseUrl: "http://127.0.0.1:1/webui", port: 1, username: "operator" },
    secrets: { password: QBIT_PASSWORD },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  expectNoPlaintext(created.body);

  const raw = app.core
    .db()
    .prepare("SELECT value_json FROM settings WHERE key = ?")
    .get("lookups.tmdb_api_key") as { value_json: string };
  assert.match(raw.value_json, /freebootarr:v2:[0-9a-f]{16}:/);
  assert.equal(raw.value_json.includes(TMDB_PLAINTEXT), false);

  const providerRow = app.core
    .db()
    .prepare("SELECT secret_envelope FROM providers WHERE id = ?")
    .get("qbt-encryption") as { secret_envelope: string };
  assert.match(providerRow.secret_envelope, /freebootarr:v2:/);
  assert.equal(providerRow.secret_envelope.includes(QBIT_PASSWORD), false);

  // The value still resolves inside the process and is masked outside it.
  assert.equal(app.core.effectiveSettings().lookups.tmdb_api_key, TMDB_PLAINTEXT);
  const read = await callJson(app, "/api/settings");
  expectNoPlaintext(read.body);
  const leaf = read.body.settings.find((entry: { key: string }) => entry.key === "lookups.tmdb_api_key");
  assert.equal(leaf.value, null);
  assert.equal(leaf.writeOnly, true);

  const now = await status();
  assert.equal(now.coverage.sealed, 2);
  assert.equal(now.coverage.plaintext, 0);
  assert.equal(now.coverage.unreadable, 0);
  assert.match(now.key.fingerprint, /^[0-9a-f]{16}$/);
  assert.ok(fs.existsSync(path.join(app.stateDir, "provider-secrets.key")));
});

test("verify decrypts everything and never returns a value", async () => {
  const reply = await postJson(app, "/api/security/encryption/verify", {});
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  expectNoPlaintext(reply.body);
  assert.equal(reply.body.coverage.sealed, 2);
  assert.equal(reply.body.coverage.unreadable, 0);
  assert.equal(reply.body.unreadable.length, 0);
});

test("a rotation re-seals both stores, keeps them readable, and archives the old key", async () => {
  const before = await status();
  const dryRun = await postJson(app, "/api/security/encryption/rotate", { dryRun: true });
  assert.equal(dryRun.status, 200, JSON.stringify(dryRun.body));
  assert.equal(dryRun.body.dryRun, true);
  assert.deepEqual(dryRun.body.rewrapped, { provider: 1, setting: 1 });
  assert.equal((await status()).key.fingerprint, before.key.fingerprint, "a dry run changed the key");

  const rotated = await postJson(app, "/api/security/encryption/rotate", {});
  assert.equal(rotated.status, 200, JSON.stringify(rotated.body));
  assert.equal(rotated.body.dryRun, false);
  assert.deepEqual(rotated.body.rewrapped, { provider: 1, setting: 1 });
  assert.notEqual(rotated.body.fingerprint, rotated.body.previousFingerprint);
  assert.deepEqual(rotated.body.unreadable, []);
  expectNoPlaintext(rotated.body);

  const after = await status();
  assert.equal(after.key.fingerprint, rotated.body.fingerprint);
  assert.equal(after.key.archivedKeys, 0, "the previous key is retired once nothing needs it");

  // Both values still resolve, and the envelopes name the new key.
  assert.equal(app.core.effectiveSettings().lookups.tmdb_api_key, TMDB_PLAINTEXT);
  const settingRow = app.core
    .db()
    .prepare("SELECT value_json FROM settings WHERE key = ?")
    .get("lookups.tmdb_api_key") as { value_json: string };
  assert.match(settingRow.value_json, new RegExp(`freebootarr:v2:${after.key.fingerprint}:`));

  const verify = await postJson(app, "/api/security/encryption/verify", {});
  assert.equal(verify.body.coverage.unreadable, 0);
  assert.equal(verify.body.fingerprint, after.key.fingerprint);
});

test("the key itself never leaves the process, and neither does a secret", async () => {
  const keyFile = path.join(app.stateDir, "provider-secrets.key");
  const keyMaterial = fs.readFileSync(keyFile, "utf8").trim();
  assert.ok(keyMaterial.length > 20);

  for (const route of ["/api/security/encryption", "/api/settings", "/api/diagnostics"]) {
    const reply = await callJson(app, route);
    assert.equal(reply.status, 200, route);
    assert.equal(JSON.stringify(reply.body).includes(keyMaterial), false, route);
    expectNoPlaintext(reply.body);
  }
  const verify = await postJson(app, "/api/security/encryption/verify", {});
  assert.equal(JSON.stringify(verify.body).includes(keyMaterial), false);
});

test("seal is idempotent and reports nothing once every secret is sealed", async () => {
  const first = await postJson(app, "/api/security/encryption/seal", {});
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.sealed, [], "the boot backfill and the writes already sealed everything");
  const again = await postJson(app, "/api/security/encryption/seal", {});
  assert.deepEqual(again.body.sealed, []);
});

test("the surface answers 405 and 404 rather than guessing", async () => {
  const wrongMethod = await postJson(app, "/api/security/encryption", {});
  assert.equal(wrongMethod.status, 405);

  const verifyGet = await callJson(app, "/api/security/encryption/verify");
  assert.equal(verifyGet.status, 405);

  const unknown = await postJson(app, "/api/security/encryption/nonsense", {});
  assert.equal(unknown.status, 404);

  const badBody = await postJson(app, "/api/security/encryption/rotate", { rotate: true });
  assert.equal(badBody.status, 400);
});
