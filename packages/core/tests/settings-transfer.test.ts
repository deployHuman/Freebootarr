/**
 * The settings document: overrides out, a merge back in, a preview that shares
 * the planner with the write.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-settings-transfer-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type DbModule = typeof import("../src/db.js");
type MigrationsModule = typeof import("../src/migrations.js");
type SettingsModule = typeof import("../src/settings.js");
type TransferModule = typeof import("../src/settings/transfer.js");

let dbmod: DbModule;
let migrations: MigrationsModule;
let settings: SettingsModule;
let transfer: TransferModule;

before(async () => {
  dbmod = await import("../src/db.js");
  migrations = await import("../src/migrations.js");
  settings = await import("../src/settings.js");
  transfer = await import("../src/settings/transfer.js");
  migrations.migrate();
});

after(() => {
  dbmod?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

test("an export carries the overrides, not the defaults", () => {
  const written = settings.writeSettings([{ key: "metrics.enabled", value: true }], "test");
  assert.equal(written.ok, true);

  const exported = transfer.exportSettings(new Date("2026-12-05T00:00:00.000Z"));
  assert.equal(exported.format, "freebootarr.settings");
  assert.equal(exported.version, 1);
  assert.equal(exported.exportedAt, "2026-12-05T00:00:00.000Z");
  assert.deepEqual(exported.settings, { "metrics.enabled": true });
  assert.equal("logs.level" in exported.settings, false, "a default is not an override");
});

test("an export omits the write-only lookup keys", () => {
  const written = settings.writeSettings(
    [
      { key: "lookups.tmdb_api_key", value: "test-tmdb-key" },
      { key: "lookups.acoustid_api_key", value: "test-acoustid-key" },
    ],
    "test",
  );
  assert.equal(written.ok, true);

  const exported = transfer.exportSettings(new Date("2026-12-05T00:00:00.000Z"));
  assert.equal("lookups.tmdb_api_key" in exported.settings, false);
  assert.equal("lookups.acoustid_api_key" in exported.settings, false);
  assert.equal("lookups.musicbrainz_contact" in exported.settings, false);
});

test("a dry run reports the batch and writes nothing; an apply writes it once", () => {
  const document = {
    format: "freebootarr.settings",
    version: 1,
    exportedAt: "2026-12-05T00:00:00.000Z",
    // Not the default: a value equal to the default is dropped by the sparse
    // store, which is a different case from an override being written.
    settings: { "logs.level": "warn" },
  };

  const preview = transfer.applySettingsDocument(document, "test", { dryRun: true });
  assert.equal(preview.ok, true);
  if (!preview.ok) return;
  assert.deepEqual(preview.result.added, ["logs.level"]);
  assert.deepEqual(preview.result.applied, []);
  assert.equal(settings.effectiveSettings().logs.level, "debug", "a dry run changed the value");

  const applied = transfer.applySettingsDocument(document, "test");
  assert.equal(applied.ok, true);
  if (!applied.ok) return;
  assert.deepEqual(applied.result.applied, ["logs.level"]);
  assert.equal(settings.effectiveSettings().logs.level, "warn");

  const again = transfer.applySettingsDocument(document, "test");
  assert.equal(again.ok, true);
  if (!again.ok) return;
  assert.deepEqual(again.result.applied, []);
  assert.deepEqual(again.result.unchanged, ["logs.level"]);
});

test("an unknown key or a newer document refuses the whole batch", () => {
  const unknown = transfer.applySettingsDocument(
    {
      format: "freebootarr.settings",
      version: 1,
      settings: { "not.a.setting": 1 },
    },
    "test",
  );
  assert.equal(unknown.ok, false);
  if (unknown.ok) return;
  assert.match(unknown.errors.map((error) => error.path).join(","), /not\.a\.setting/);

  const newer = transfer.applySettingsDocument(
    { format: "freebootarr.settings", version: 2, settings: {} },
    "test",
  );
  assert.equal(newer.ok, false);
  if (newer.ok) return;
  assert.equal(newer.errors[0]?.path, "version");
  assert.match(newer.errors[0]?.message ?? "", /newer build/);

  const wrongFormat = transfer.applySettingsDocument({ format: "other", version: 1, settings: {} }, "test");
  assert.equal(wrongFormat.ok, false);
});
