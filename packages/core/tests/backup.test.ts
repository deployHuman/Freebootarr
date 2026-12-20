/**
 * Three-level backup: encrypted configuration round trip, full-state archive
 * staging/restore, and the refusals that keep secrets and paths contained.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { DatabaseSync } from "node:sqlite";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-backup-core-"));
const targetDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-backup-target-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.FREEBOOTARR_PROVIDER_KEY;
delete process.env.OVERTURE_PROVIDER_KEY;
delete process.env.FREEBOOTARR_ARTWORK_DIR;
delete process.env.OVERTURE_ARTWORK_DIR;

type CoreModule = typeof import("../src/index.js");
type DbModule = typeof import("../src/db.js");
type MigrationsModule = typeof import("../src/migrations.js");
type ProviderStoreModule = typeof import("../src/registry/store.js");
type IntegrationModule = typeof import("../src/integrations/instance.js");
type DefinitionStoreModule = typeof import("../src/indexers/definition/store.js");
type ShippedModule = typeof import("../src/indexers/definitions/shipped.js");

let core: CoreModule;
let dbmod: DbModule;
let migrations: MigrationsModule;
let ProviderStore: ProviderStoreModule["ProviderStore"];
let IntegrationConfigStore: IntegrationModule["IntegrationConfigStore"];
let definitions: DefinitionStoreModule;
let shipped: ShippedModule;

const PASS = "correct horse battery staple";
const TMDB_SECRET = "backup-tmdb-secret";
const DELUGE_SECRET = "backup-deluge-secret";
const QBIT_SECRET = "backup-qbit-secret";

before(async () => {
  core = await import("../src/index.js");
  dbmod = await import("../src/db.js");
  migrations = await import("../src/migrations.js");
  ({ ProviderStore } = await import("../src/registry/store.js"));
  ({ IntegrationConfigStore } = await import("../src/integrations/instance.js"));
  definitions = await import("../src/indexers/definition/store.js");
  shipped = await import("../src/indexers/definitions/shipped.js");
  migrations.migrate();
  core.resetDefaultSecretStore();
});

after(() => {
  dbmod?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
  fs.rmSync(targetDir, { recursive: true, force: true });
});

async function readStream(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

test("configuration encryption refuses wrong passphrases and tampering", async () => {
  const payload = { format: "freebootarr.configuration", secret: "not-in-cleartext" };
  const document = await core.encryptBackupJson(payload, PASS);
  assert.equal(document.format, "freebootarr.backup");
  assert.equal(JSON.stringify(document).includes("not-in-cleartext"), false);
  assert.deepEqual(await core.decryptBackupJson(document, PASS), payload);

  await assert.rejects(
    () => core.decryptBackupJson(document, "wrong passphrase here"),
    (error: unknown) => error instanceof core.BackupCryptoError && error.code === "wrong-passphrase",
  );

  const tampered = {
    ...document,
    ciphertext: Buffer.from(
      Buffer.from(document.ciphertext, "base64").map((byte, index) => (index === 0 ? byte ^ 1 : byte)),
    ).toString("base64"),
  };
  await assert.rejects(
    () => core.decryptBackupJson(tampered, PASS),
    (error: unknown) => error instanceof core.BackupCryptoError && error.code === "wrong-passphrase",
  );

  await assert.rejects(
    () => core.encryptBackupJson(payload, "short"),
    (error: unknown) => error instanceof core.BackupCryptoError && error.code === "passphrase-short",
  );
});

test("configuration backup carries credentials and merges with a preview", async () => {
  core.writeSettings(
    [
      { key: "lookups.tmdb_api_key", value: TMDB_SECRET },
      { key: "logs.level", value: "warn" },
    ],
    "test:backup",
  );

  const providers = new ProviderStore();
  providers.create({
    id: "deluge-main",
    kind: "download-client",
    implementation: "deluge",
    name: "Deluge",
    settings: { baseUrl: "http://127.0.0.1:8112" },
    secrets: { password: DELUGE_SECRET },
  });

  const integrations = new IntegrationConfigStore({ env: {} });
  integrations.add(
    {
      kind: "qbittorrent",
      name: "qBit",
      baseUrl: "http://127.0.0.1:8080",
      apiKey: QBIT_SECRET,
      username: "admin",
      category: "music",
      enabled: true,
    },
    "test:backup",
  );
  const integrationId = integrations.exportStoredInstances()[0]?.id as string;

  const definition = shipped.shippedDefinitions()[0];
  assert.ok(definition);
  const saved = definitions.saveDefinition(definition);
  assert.equal(saved.ok, true);
  providers.create({
    id: "stub-site",
    kind: "site",
    implementation: "definition",
    name: "Stub site",
    settings: { definitionId: definition.id },
  });

  const stores = { providers, integrations };
  const document = await core.exportConfigurationBackup(stores, PASS);
  const serialized = JSON.stringify(document);
  for (const secret of [TMDB_SECRET, DELUGE_SECRET, QBIT_SECRET]) {
    assert.equal(serialized.includes(secret), false, "an export must not carry plaintext credentials");
  }

  // Change every kind of item after the export.
  core.writeSettings([{ key: "lookups.tmdb_api_key", value: "changed-tmdb" }], "test:backup");
  providers.update("deluge-main", { secrets: { password: "changed-deluge" } });
  providers.update("stub-site", { name: "Changed stub site" });
  integrations.update(integrationId, { apiKey: "changed-qbit" }, "test:backup");
  definitions.removeDefinition(definition.id);

  await assert.rejects(
    () => core.importConfigurationBackup(document, "wrong passphrase here", stores, { dryRun: true }),
    (error: unknown) => error instanceof core.BackupCryptoError,
  );

  const preview = await core.importConfigurationBackup(document, PASS, stores, {
    dryRun: true,
    actor: "test:backup",
  });
  assert.equal(preview.ok, true);
  if (!preview.ok) return;
  assert.equal(preview.report.dryRun, true);
  assert.ok(preview.report.settings.changed.includes("lookups.tmdb_api_key"));
  assert.ok(preview.report.providers.changed.includes("deluge-main"));
  assert.ok(
    preview.report.providers.changed.includes("stub-site"),
    "a provider naming a definition in the same backup must validate",
  );
  assert.ok(preview.report.integrations.changed.includes(integrationId));
  assert.ok(preview.report.definitions.added.includes(definition.id));
  assert.deepEqual(preview.report.settings.applied, []);
  assert.deepEqual(preview.report.providers.applied, []);
  assert.equal(JSON.stringify(preview.report).includes(TMDB_SECRET), false);
  // A dry run wrote nothing.
  assert.equal(core.effectiveSettings().lookups.tmdb_api_key, "changed-tmdb");
  assert.equal(providers.withSecrets("deluge-main")?.secrets.password, "changed-deluge");
  assert.equal(integrations.apiKeyFor(integrationId), "changed-qbit");
  assert.equal(definitions.listDefinitions().definitions.some((entry) => entry.definition.id === definition.id), false);

  const applied = await core.importConfigurationBackup(document, PASS, stores, {
    dryRun: false,
    actor: "test:backup",
  });
  assert.equal(applied.ok, true);
  if (!applied.ok) return;
  assert.equal(applied.report.dryRun, false);
  assert.ok(applied.report.settings.applied.includes("lookups.tmdb_api_key"));
  assert.ok(applied.report.providers.applied.includes("deluge-main"));
  assert.ok(applied.report.providers.applied.includes("stub-site"));
  assert.equal(providers.get("stub-site")?.name, "Stub site");
  assert.ok(applied.report.integrations.applied.includes(integrationId));
  assert.ok(applied.report.definitions.applied.includes(definition.id));
  assert.equal(core.effectiveSettings().lookups.tmdb_api_key, TMDB_SECRET);
  assert.equal(providers.withSecrets("deluge-main")?.secrets.password, DELUGE_SECRET);
  assert.equal(integrations.apiKeyFor(integrationId), QBIT_SECRET);
  assert.equal(definitions.getDefinition(definition.id).ok, true);
});

test("state archive exports state without artwork and restores through staging", async () => {
  fs.writeFileSync(path.join(stateDir, "logs.jsonl"), '{"line":"state-log-marker"}\n');
  fs.mkdirSync(path.join(stateDir, "keys"), { recursive: true });
  fs.writeFileSync(path.join(stateDir, "keys", "old.key"), "old-key-marker\n", { mode: 0o600 });
  fs.mkdirSync(path.join(stateDir, "plugins", "demo"), { recursive: true });
  fs.writeFileSync(path.join(stateDir, "plugins", "demo", "plugin.json"), '{"id":"demo"}\n');
  fs.mkdirSync(path.join(stateDir, "artwork"), { recursive: true });
  fs.writeFileSync(path.join(stateDir, "artwork", "poster.jpg"), Buffer.from([1, 2, 3, 4]));

  const exported = await core.exportStateArchive(PASS, { now: new Date("2026-12-14T10:00:00.000Z") });
  assert.equal(exported.header.format, "freebootarr.state");
  assert.ok(exported.summary.files >= 5);
  assert.ok(exported.summary.omitted.some((entry) => entry.includes("artwork")));
  assert.equal(exported.summary.environmentNotes.some((entry) => entry.includes("OVERTURE_STATE_DIR")), false);
  const archive = await readStream(exported.stream);
  const newline = archive.indexOf(0x0a);
  assert.ok(newline > 0);
  const header = JSON.parse(archive.subarray(0, newline).toString("utf8")) as { format: string };
  assert.equal(header.format, "freebootarr.state");
  assert.equal(archive.includes(Buffer.from("state-log-marker")), false, "payload is encrypted");
  assert.equal(archive.includes(Buffer.from("old-key-marker")), false, "key file is encrypted");

  const oldTargetFile = path.join(targetDir, "old.txt");
  fs.writeFileSync(oldTargetFile, "before restore\n");

  const wrong = await core
    .restoreStateArchive(Readable.from([archive]), { passphrase: "wrong passphrase here", dryRun: true, stateDir: targetDir })
    .then(
      () => null,
      (error: unknown) => error,
    );
  assert.ok(wrong instanceof core.BackupCryptoError || wrong instanceof core.BackupStateError);
  assert.equal(fs.existsSync(oldTargetFile), true);
  assert.equal(
    fs.readdirSync(targetDir).some((entry) => entry.startsWith(".freebootarr-")),
    false,
    "a refused restore leaves no staging directory",
  );

  const preview = await core.restoreStateArchive(Readable.from([archive]), {
    passphrase: PASS,
    dryRun: true,
    stateDir: targetDir,
  });
  assert.equal(preview.dryRun, true);
  assert.equal(preview.staged, false);
  assert.equal(preview.summary.schemaVersion, core.LATEST_VERSION);
  assert.equal(fs.existsSync(oldTargetFile), true);
  assert.equal(fs.existsSync(path.join(targetDir, "app.db")), false);

  const staged = await core.restoreStateArchive(Readable.from([archive]), {
    passphrase: PASS,
    dryRun: false,
    stateDir: targetDir,
  });
  assert.equal(staged.staged, true);
  assert.equal(staged.restartRequired, true);
  assert.equal(fs.existsSync(path.join(targetDir, ".freebootarr-restore-pending")), true);
  assert.equal(fs.existsSync(oldTargetFile), true, "staging does not touch live state");

  const applied = core.applyPendingStateRestoreSync({ stateDir: targetDir });
  assert.ok(applied !== null);
  assert.equal(applied.applied, true);
  assert.equal(fs.existsSync(oldTargetFile), false);
  assert.equal(fs.existsSync(path.join(targetDir, "logs.jsonl")), true);
  assert.equal(fs.readFileSync(path.join(targetDir, "logs.jsonl"), "utf8"), '{"line":"state-log-marker"}\n');
  assert.equal(fs.readFileSync(path.join(targetDir, "keys", "old.key"), "utf8"), "old-key-marker\n");
  assert.equal(fs.readFileSync(path.join(targetDir, "plugins", "demo", "plugin.json"), "utf8"), '{"id":"demo"}\n');
  assert.equal(fs.existsSync(path.join(targetDir, "artwork")), false);
  assert.equal(fs.existsSync(path.join(targetDir, ".freebootarr-restore-pending")), false);
  assert.equal(fs.existsSync(path.join(targetDir, ".freebootarr-restore-previous")), false);

  const restoredDb = new DatabaseSync(path.join(targetDir, "app.db"), { readOnly: true });
  try {
    const row = restoredDb.prepare("PRAGMA user_version").get() as { user_version: number };
    assert.equal(row.user_version, core.LATEST_VERSION);
  } finally {
    restoredDb.close();
  }
});

test("state restore refuses traversal paths and truncated archives", async () => {
  const header = await core.createStateArchiveHeader(PASS);
  const manifest = {
    format: core.STATE_PAYLOAD_FORMAT,
    version: 1,
    createdAt: new Date().toISOString(),
    schemaVersion: core.LATEST_VERSION,
    files: [{ path: "../escape.txt", size: 0, mode: 0o600, mtimeMs: 0 }],
    omitted: [],
    environmentNotes: [],
    notes: [],
  };
  const payload = gzipSync(Buffer.from(`${JSON.stringify(manifest)}\n`, "utf8"));
  const cipher = createCipheriv("aes-256-gcm", header.key, header.iv, { authTagLength: core.BACKUP_TAG_BYTES });
  cipher.setAAD(header.aad);
  const ciphertext = Buffer.concat([cipher.update(payload), cipher.final()]);
  const tag = cipher.getAuthTag();
  const malicious = Buffer.concat([header.headerLine, ciphertext, tag]);

  await assert.rejects(
    () =>
      core.restoreStateArchive(Readable.from([malicious]), {
        passphrase: PASS,
        dryRun: true,
        stateDir: targetDir,
      }),
    (error: unknown) => error instanceof core.BackupStateError && error.code === "invalid",
  );
  assert.equal(fs.existsSync(path.resolve(targetDir, "..", "escape.txt")), false);

  const exported = await core.exportStateArchive(PASS);
  const archive = await readStream(exported.stream);
  await assert.rejects(
    () =>
      core.restoreStateArchive(Readable.from([archive.subarray(0, archive.length - 4)]), {
        passphrase: PASS,
        dryRun: true,
        stateDir: targetDir,
      }),
    (error: unknown) =>
      error instanceof core.BackupStateError || error instanceof core.BackupCryptoError,
  );
  assert.equal(
    fs.readdirSync(targetDir).some((entry) => entry.startsWith(".freebootarr-")),
    false,
  );
});

test("state headers expose only KDF/cipher metadata", async () => {
  const header = await core.createStateArchiveHeader(PASS);
  const bytes = Buffer.from(header.headerLine.toString("utf8"), "utf8");
  assert.equal(bytes.includes(Buffer.from(PASS)), false);
  assert.equal(bytes.includes(Buffer.from("freebootarr.state")), true);
});
