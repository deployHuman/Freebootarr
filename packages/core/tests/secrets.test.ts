/**
 * Encryption at rest: one envelope, one keyring, two stores.
 *
 * These are the guarantees the Encryption page and every credential store rely
 * on: a plaintext never reaches `value_json`, a ciphertext copied to another row
 * does not authenticate, and a rotation is safe to interrupt.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-secrets-"));
process.env.FREEBOOTARR_STATE_DIR = stateDir;
delete process.env.OVERTURE_STATE_DIR;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_PROVIDER_KEY;
delete process.env.OVERTURE_PROVIDER_KEY;

type SecretsModule = typeof import("../src/secrets/index.js");
type MaintenanceModule = typeof import("../src/secrets/maintenance.js");
type SettingsModule = typeof import("../src/settings.js");
type TransferModule = typeof import("../src/settings/transfer.js");
type RegistryModule = typeof import("../src/registry/store.js");
type DbModule = typeof import("../src/db.js");

let secrets: SecretsModule;
let maintenance: MaintenanceModule;
let settings: SettingsModule;
let transfer: TransferModule;
let registry: RegistryModule;
let dbmod: DbModule;

const KEY_FILE = path.join(stateDir, "provider-secrets.key");
const KEY_DIR = path.join(stateDir, "keys");
const TMDB_SECRET = "tmdb-key-must-not-reach-the-database";
const DELUGE_PASSWORD = "deluge-password-must-not-reach-the-database";
const PROVIDER_ID = "sealed-deluge";

before(async () => {
  dbmod = await import("../src/db.js");
  const migrations = await import("../src/migrations.js");
  secrets = await import("../src/secrets/index.js");
  maintenance = await import("../src/secrets/maintenance.js");
  settings = await import("../src/settings.js");
  transfer = await import("../src/settings/transfer.js");
  registry = await import("../src/registry/store.js");
  migrations.migrate();
  secrets.resetDefaultSecretStore();
});

after(() => {
  dbmod?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function db() {
  return dbmod.db();
}

function settingRow(key: string): { value_json: string; note: string | null } | undefined {
  return db()
    .prepare("SELECT value_json, note FROM settings WHERE key = ?")
    .get(key) as unknown as { value_json: string; note: string | null } | undefined;
}

function deleteSetting(key: string): void {
  db().prepare("DELETE FROM settings WHERE key = ?").run(key);
}

function insertPlaintextSetting(key: string, value: string): void {
  db()
    .prepare(
      `INSERT INTO settings (key, value_json, note, updated_at_ms, updated_by)
       VALUES (?, ?, NULL, epoch_ms(?), 'test:legacy')
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json,
         updated_at_ms = excluded.updated_at_ms, updated_by = excluded.updated_by`,
    )
    .run(key, JSON.stringify(value), new Date().toISOString());
}

function rawEventCount(type: string): number {
  const row = db()
    .prepare("SELECT COUNT(*) AS count FROM events WHERE type = ?")
    .get(type) as unknown as { count: number };
  return row.count;
}

function latestRawEvent(type: string): { payload_json: string } | undefined {
  return db()
    .prepare("SELECT payload_json FROM events WHERE type = ? ORDER BY id DESC LIMIT 1")
    .get(type) as unknown as { payload_json: string } | undefined;
}

function providerEnvelope(id: string = PROVIDER_ID): string | null {
  const row = db()
    .prepare("SELECT secret_envelope FROM providers WHERE id = ?")
    .get(id) as unknown as { secret_envelope: string | null } | undefined;
  return row?.secret_envelope ?? null;
}

/** Build a legacy `v1:` envelope with the AAD v1 was written under. */
function legacyEnvelope(key: Buffer, id: string, plaintext: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(`freebootarr/provider/${id}/v1`, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${nonce.toString("base64")}:${tag.toString("base64")}:${ciphertext.toString("base64")}`;
}

/** Flip one character of the ciphertext, leaving the envelope shape intact. */
function tamperedEnvelope(envelope: string): string {
  const cut = envelope.lastIndexOf(":");
  assert.ok(cut > 0, "the envelope carries a ciphertext field");
  const ciphertext = envelope.slice(cut + 1);
  assert.ok(ciphertext.length > 0, "the envelope carries a non-empty ciphertext");
  const replacement = ciphertext.startsWith("A") ? "B" : "A";
  return `${envelope.slice(0, cut + 1)}${replacement}${ciphertext.slice(1)}`;
}

// ------------------------------------------------------------------ envelope

test("a sealed value round-trips and names its key in a freebootarr v2 header", () => {
  const key = randomBytes(32);
  const sealed = secrets.sealWithKey(key, "provider", "alpha", "hunter2");

  assert.match(sealed, /^freebootarr:v2:[0-9a-f]{16}:/);
  assert.equal(sealed.split(":")[2], secrets.keyIdOf(key), "the header is the key fingerprint");
  assert.equal(secrets.isEnvelope(sealed), true);
  assert.equal(secrets.openWithKey(key, "provider", "alpha", secrets.parseEnvelope(sealed)), "hunter2");
});

test("a plaintext that merely starts with v1 is not an envelope, a real legacy one is", () => {
  assert.equal(secrets.isEnvelope("v1:not-a-secret"), false, "one field is not an envelope");
  assert.equal(secrets.isEnvelope("v1:open sesame"), false, "spaces are not base64");
  assert.equal(secrets.isEnvelope("v1:alpha:beta"), false, "three fields are not an envelope");

  const key = randomBytes(32);
  const legacy = legacyEnvelope(key, "legacy-site", "old-password");
  assert.equal(secrets.isEnvelope(legacy), true, "a real v1 envelope stays recognisable");

  const parsed = secrets.parseEnvelope(legacy);
  assert.equal(parsed.version, "v1");
  assert.equal(parsed.keyId, null, "v1 named no key");
  assert.equal(secrets.openWithKey(key, "provider", "legacy-site", parsed), "old-password");
});

test("AAD binds a ciphertext to its scope and id", () => {
  const key = randomBytes(32);
  const parsed = secrets.parseEnvelope(secrets.sealWithKey(key, "provider", "a", "bound"));

  assert.throws(
    () => secrets.openWithKey(key, "provider", "b", parsed),
    (error: unknown) =>
      error instanceof secrets.SecretEnvelopeError && error.code === "secret-unreadable",
    "another provider id must not authenticate",
  );
  assert.throws(
    () => secrets.openWithKey(key, "setting", "a", parsed),
    (error: unknown) =>
      error instanceof secrets.SecretEnvelopeError && error.code === "secret-unreadable",
    "a provider envelope must not open as a setting",
  );
});

// ------------------------------------------------------------------- keyring

test("the first seal creates a 0600 key file that a second store reads back", () => {
  assert.equal(fs.existsSync(KEY_FILE), false, "no key exists before the first sealed write");

  const first = new secrets.SecretStore({ stateDir });
  const sealed = first.seal("provider", "created", "created-secret");

  assert.equal(fs.existsSync(KEY_FILE), true, "the first seal creates the canonical key");
  assert.equal(fs.statSync(KEY_FILE).mode & 0o777, 0o600);

  const second = new secrets.SecretStore({ stateDir });
  assert.equal(second.open("provider", "created", sealed), "created-secret");

  const status = second.status();
  assert.equal(status.source, "file");
  assert.match(status.fingerprint, /^[0-9a-f]{16}$/);
  assert.equal(status.fingerprint.length, 16);
  assert.equal(status.keyFile, KEY_FILE);
  assert.equal(status.createdAt === null, false, "a file-backed key has a creation time");
});

test("a set but invalid key variable is refused instead of falling back to the file", () => {
  const before = fs.readFileSync(KEY_FILE, "utf8");
  const store = new secrets.SecretStore({
    stateDir,
    env: { FREEBOOTARR_PROVIDER_KEY: "not-a-valid-key" },
  });

  assert.throws(
    () => store.seal("provider", "env", "value"),
    (error: unknown) =>
      error instanceof secrets.SecretEnvelopeError && error.code === "secret-key-invalid",
  );
  assert.equal(fs.readFileSync(KEY_FILE, "utf8"), before, "the canonical key file is untouched");
});

// ------------------------------------------------------------------ rotation

test("a rotation archives the old key and keeps every pre-rotation envelope readable", () => {
  const store = new secrets.SecretStore({ stateDir });
  const beforeId = store.status().fingerprint;
  const one = store.seal("provider", "rotate-a", "first-value");
  const two = store.seal("setting", "rotate.b", "second-value");

  const { previousKeyId, currentKeyId } = store.keyring.rotate();
  assert.equal(previousKeyId, beforeId, "the key that sealed the rows is the one archived");
  assert.notEqual(currentKeyId, previousKeyId);

  assert.equal(store.open("provider", "rotate-a", one), "first-value");
  assert.equal(store.open("setting", "rotate.b", two), "second-value");

  const fresh = store.seal("provider", "rotate-a", "third-value");
  assert.ok(fresh.startsWith(`freebootarr:v2:${currentKeyId}:`), "a new seal names the new key");

  const archived = path.join(KEY_DIR, `${previousKeyId}.key`);
  assert.equal(fs.existsSync(archived), true, "the old key is archived under keys/<id>.key");
  assert.equal(fs.statSync(archived).mode & 0o777, 0o600);

  assert.deepEqual(
    store.keyring.retireArchived(new Set([currentKeyId, previousKeyId])),
    [],
    "a key the caller still needs is kept",
  );
  assert.equal(fs.existsSync(archived), true);

  assert.deepEqual(
    store.keyring.retireArchived(new Set([currentKeyId])),
    [previousKeyId],
    "an unused archived key is retired",
  );
  assert.equal(fs.existsSync(archived), false);
});

test("an interrupted rotation leaves the old key readable by a fresh store", () => {
  const store = new secrets.SecretStore({ stateDir });
  const preRotation = store.seal("provider", "interrupted", "before-the-crash");

  const { previousKeyId } = store.keyring.rotate();

  const fresh = new secrets.SecretStore({ stateDir });
  assert.equal(fresh.status().fingerprint, store.status().fingerprint);
  assert.equal(fresh.open("provider", "interrupted", preRotation), "before-the-crash");
  assert.equal(
    fs.existsSync(path.join(KEY_DIR, `${previousKeyId}.key`)),
    true,
    "the rotation archived the sealing key before it was replaced",
  );
});

// ------------------------------------------------------------------ settings

test("a write-only setting is stored sealed, described blank, and never exported", () => {
  const written = settings.writeSettings(
    [{ key: "lookups.tmdb_api_key", value: TMDB_SECRET, note: "set by the test" }],
    "test:secrets",
  );
  assert.equal(written.ok, true);
  if (written.ok) assert.deepEqual(written.changed, ["lookups.tmdb_api_key"]);

  const row = settingRow("lookups.tmdb_api_key");
  assert.ok(row, "the override row exists");
  const stored = JSON.parse(row.value_json) as unknown;
  assert.equal(typeof stored, "string", "value_json holds a JSON string");
  assert.ok((stored as string).startsWith("freebootarr:v2:"), "the string is an envelope");
  assert.equal(row.value_json.includes(TMDB_SECRET), false, "the plaintext is not in the row");

  assert.equal(settings.effectiveSettings().lookups.tmdb_api_key, TMDB_SECRET);

  const description = settings
    .describeSettings()
    .find((entry) => entry.key === "lookups.tmdb_api_key");
  assert.ok(description, "the leaf is described");
  assert.equal(description.value, null, "a configured write-only value is described as null");
  assert.equal(description.writeOnly, true);

  assert.equal(
    Object.hasOwn(transfer.exportSettings().settings, "lookups.tmdb_api_key"),
    false,
    "an export omits the write-only leaf",
  );

  const event = latestRawEvent("settings.changed");
  assert.ok(event, "the write is audited");
  assert.equal(
    event.payload_json.includes(TMDB_SECRET),
    false,
    "the stored event payload carries no plaintext",
  );
  const payload = JSON.parse(event.payload_json) as { key: string; after: unknown };
  assert.equal(payload.key, "lookups.tmdb_api_key");
  assert.equal(payload.after, null);
});

test("a blank write removes the row, and a legacy plaintext row still reads", () => {
  const written = settings.writeSettings(
    [{ key: "lookups.tmdb_api_key", value: "" }],
    "test:secrets",
  );
  assert.equal(written.ok, true);
  if (written.ok) assert.deepEqual(written.changed, ["lookups.tmdb_api_key"]);

  assert.equal(settingRow("lookups.tmdb_api_key"), undefined, "blank is the default, so no row");
  assert.equal(settings.effectiveSettings().lookups.tmdb_api_key, "");

  insertPlaintextSetting("lookups.acoustid_api_key", "legacy-plain-key");
  try {
    assert.equal(
      settings.effectiveSettings().lookups.acoustid_api_key,
      "legacy-plain-key",
      "a row written before encryption still resolves",
    );
  } finally {
    deleteSetting("lookups.acoustid_api_key");
  }
});

test("sealPendingSettings encrypts a plaintext row once and emits no event", () => {
  deleteSetting("lookups.tmdb_api_key");
  insertPlaintextSetting("lookups.tmdb_api_key", TMDB_SECRET);

  const eventsBefore = rawEventCount("settings.changed");
  const sealed = maintenance.sealPendingSettings();

  assert.deepEqual(sealed.sealed, ["lookups.tmdb_api_key"]);
  const row = settingRow("lookups.tmdb_api_key");
  assert.ok(row);
  const stored = JSON.parse(row.value_json) as unknown;
  assert.ok(
    typeof stored === "string" && stored.startsWith("freebootarr:v2:"),
    "the plaintext row is sealed in place",
  );
  assert.equal(settings.effectiveSettings().lookups.tmdb_api_key, TMDB_SECRET);

  assert.deepEqual(maintenance.sealPendingSettings().sealed, [], "the backfill is idempotent");
  assert.equal(rawEventCount("settings.changed"), eventsBefore, "sealing is not a settings change");
});

// ------------------------------------------------------------------ coverage

test("verify counts a secret setting and a provider secret, and names a tampered row", () => {
  deleteSetting("lookups.tmdb_api_key");
  deleteSetting("lookups.acoustid_api_key");
  secrets.resetSecretTrouble();

  settings.writeSettings(
    [{ key: "lookups.tmdb_api_key", value: TMDB_SECRET }],
    "test:secrets",
  );

  const providerStore = new registry.ProviderStore({
    secretStore: new secrets.SecretStore({ keyFile: KEY_FILE }),
  });
  providerStore.create({
    id: PROVIDER_ID,
    kind: "download-client",
    implementation: "deluge",
    name: "Sealed deluge",
    settings: { baseUrl: "http://127.0.0.1:8112" },
    secrets: { password: DELUGE_PASSWORD },
  });

  const report = maintenance.inspectSecrets();
  assert.equal(report.coverage.sealed, 2);
  assert.equal(report.coverage.plaintext, 0);
  assert.equal(report.coverage.unreadable, 0);
  assert.equal(report.coverage.legacy, 0);
  assert.equal(report.plaintext.length, 0);
  assert.equal(report.unreadable.length, 0);

  const original = providerEnvelope();
  assert.ok(original !== null, "the provider row carries an envelope");
  db()
    .prepare("UPDATE providers SET secret_envelope = ? WHERE id = ?")
    .run(tamperedEnvelope(original), PROVIDER_ID);
  secrets.resetSecretTrouble();

  const damaged = maintenance.inspectSecrets();
  assert.equal(damaged.coverage.sealed, 2);
  assert.equal(damaged.coverage.plaintext, 0);
  assert.equal(damaged.coverage.unreadable, 1);
  assert.equal(damaged.unreadable.length, 1);
  assert.equal(damaged.unreadable[0]?.id, PROVIDER_ID, "the report names the row");
  assert.equal(damaged.unreadable[0]?.scope, "provider");
  assert.equal(
    damaged.unreadable[0]?.reason.includes(DELUGE_PASSWORD),
    false,
    "the reason never carries the value",
  );
  const rendered = JSON.stringify(damaged);
  assert.equal(rendered.includes(DELUGE_PASSWORD), false);
  assert.equal(rendered.includes(TMDB_SECRET), false);

  db()
    .prepare("UPDATE providers SET secret_envelope = ? WHERE id = ?")
    .run(original, PROVIDER_ID);
  assert.equal(maintenance.inspectSecrets().coverage.unreadable, 0, "the damage was repaired");
});

test("rotateSecrets re-seals both stores, and a dry run changes nothing", () => {
  const beforeStatus = secrets.defaultSecretStore().status();
  const beforeSettings = settingRow("lookups.tmdb_api_key")?.value_json;
  const beforeProvider = providerEnvelope();
  assert.ok(beforeSettings !== undefined && beforeProvider !== null);

  const report = maintenance.rotateSecrets();
  assert.equal(report.dryRun, false);
  assert.equal(report.previousFingerprint, beforeStatus.fingerprint);
  assert.notEqual(report.fingerprint, beforeStatus.fingerprint);
  assert.deepEqual(report.rewrapped, { provider: 1, setting: 1 });
  assert.deepEqual(report.unreadable, []);

  const afterSettings = settingRow("lookups.tmdb_api_key")?.value_json;
  const afterProvider = providerEnvelope();
  assert.ok(afterSettings !== undefined && afterProvider !== null);
  assert.notEqual(afterSettings, beforeSettings, "the settings row was re-sealed");
  assert.notEqual(afterProvider, beforeProvider, "the provider row was re-sealed");

  const reader = new secrets.SecretStore({ keyFile: KEY_FILE });
  const sealedSetting = JSON.parse(afterSettings) as unknown;
  assert.ok(typeof sealedSetting === "string");
  assert.equal(reader.open("setting", "lookups.tmdb_api_key", sealedSetting), TMDB_SECRET);
  assert.equal(settings.effectiveSettings().lookups.tmdb_api_key, TMDB_SECRET);

  const providerStore = new registry.ProviderStore({ secretStore: reader });
  assert.equal(providerStore.withSecrets(PROVIDER_ID)?.secrets.password, DELUGE_PASSWORD);

  const fingerprint = secrets.defaultSecretStore().status().fingerprint;
  const rowBefore = settingRow("lookups.tmdb_api_key")?.value_json;
  const providerBefore = providerEnvelope();
  const keyBefore = fs.readFileSync(KEY_FILE, "utf8");

  const dry = maintenance.rotateSecrets({ dryRun: true });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.fingerprint, fingerprint);
  assert.equal(dry.previousFingerprint, fingerprint);
  assert.deepEqual(dry.rewrapped, { provider: 1, setting: 1 });
  assert.deepEqual(dry.retiredKeys, []);
  assert.deepEqual(dry.unreadable, []);

  assert.equal(settingRow("lookups.tmdb_api_key")?.value_json, rowBefore, "no row changed");
  assert.equal(providerEnvelope(), providerBefore, "no provider row changed");
  assert.equal(fs.readFileSync(KEY_FILE, "utf8"), keyBefore, "no key was created or replaced");
});

test("an integration credential is sealed in the integration scope and rotates with the rest", async () => {
  const INTEGRATION_SECRET = "integration-secret-must-not-reach-the-database";
  const { IntegrationConfigStore } = await import("../src/integrations/instance.js");
  const store = new IntegrationConfigStore({
    env: {},
    secretStore: new secrets.SecretStore({ keyFile: KEY_FILE }),
  });
  const added = store.add(
    {
      kind: "jellyfin",
      name: "Sealed Jellyfin",
      baseUrl: "http://jelly.lan:8096",
      apiKey: INTEGRATION_SECRET,
    },
    "test:secrets",
  );
  const before = db()
    .prepare("SELECT secret_envelope FROM integrations WHERE id = ?")
    .get(added.id) as { secret_envelope: string };
  assert.match(before.secret_envelope, /^freebootarr:v2:/);
  assert.equal(before.secret_envelope.includes(INTEGRATION_SECRET), false);
  assert.equal(maintenance.inspectSecrets().coverage.sealed, 3);

  const report = maintenance.rotateSecrets();
  assert.equal(report.rewrapped.integration, 1);
  assert.deepEqual(report.unreadable, []);
  const after = db()
    .prepare("SELECT secret_envelope FROM integrations WHERE id = ?")
    .get(added.id) as { secret_envelope: string };
  assert.notEqual(after.secret_envelope, before.secret_envelope);
  const reader = new secrets.SecretStore({ keyFile: KEY_FILE });
  assert.equal(reader.open("integration", added.id, after.secret_envelope), INTEGRATION_SECRET);
  const reopened = new IntegrationConfigStore({ env: {}, secretStore: reader });
  assert.equal(reopened.apiKeyFor(added.id), INTEGRATION_SECRET);
  assert.equal(reopened.remove(added.id), true);
});
