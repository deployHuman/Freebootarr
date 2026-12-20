import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  BUNDLE_LIMITS,
  CORE_API,
  PluginActivationError,
  PluginStateError,
  PluginStateStore,
  sha256Hex,
} from "../src/plugins/index.js";
import { closeDb } from "../src/db.js";
import { migrate } from "../src/migrations.js";
import { listEvents } from "../src/events/index.js";

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), ".tmp-state-"));
process.env.OVERTURE_STATE_DIR = workspace;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

const pluginsDir = path.join(workspace, "plugins");
const store = new PluginStateStore({ dir: pluginsDir });

function manifestSource(id: string, overrides: Record<string, unknown> = {}): string {
  return JSON.stringify(
    {
      id,
      name: "State test plugin",
      version: "1.0.0",
      coreApi: CORE_API,
      entry: "main.js",
      kinds: ["scorer"],
      mediaTypes: ["movie"],
      components: ["example_component"],
      ...overrides,
    },
    null,
    2,
  );
}

function writePlugin(id: string, source: string, overrides: Record<string, unknown> = {}): string {
  const folder = path.join(pluginsDir, id);
  fs.mkdirSync(folder, { recursive: true });
  const manifest = manifestSource(id, overrides);
  fs.writeFileSync(path.join(folder, "plugin.json"), manifest, "utf8");
  if (source !== null) fs.writeFileSync(path.join(folder, "main.js"), source, "utf8");
  return manifest;
}

function install(id: string, source: string, overrides: Record<string, unknown> = {}) {
  const manifest = writePlugin(id, source, overrides);
  return store.install({
    id,
    folder: id,
    manifestHash: sha256Hex(manifest),
    actor: "test:install",
  });
}

before(() => {
  migrate();
});

after(() => {
  closeDb();
  fs.rmSync(workspace, { recursive: true, force: true });
});

test("install, activate, deactivate and remove are recorded transitions", () => {
  const id = "org.example.lifecycle";
  const installed = install(id, "export const value = 1;\n");

  assert.equal(installed.enabled, false);
  assert.equal(installed.activatedAt, null);
  assert.equal(store.get(id)?.enabled, false);

  const activated = store.activate(id, "test:activate");
  assert.equal(activated.plugin.enabled, true);
  assert.equal(activated.plugin.activatedBy, "test:activate");
  assert.equal(activated.analysis.blocking, false);

  const deactivated = store.deactivate(id, "test:deactivate");
  assert.equal(deactivated.enabled, false);
  assert.equal(deactivated.activatedAt, null);

  store.remove(id, "test:remove");
  assert.equal(store.get(id), null);
  assert.equal(fs.existsSync(path.join(pluginsDir, id)), false);

  const events = listEvents({ limit: 1000 });
  const types = events.map((event) => event.type);
  assert.ok(types.includes("plugin.installed"));
  assert.ok(types.includes("plugin.activated"));
  assert.ok(types.includes("plugin.deactivated"));
  assert.ok(types.includes("plugin.removed"));

  const installedEvent = events.find((event) => event.type === "plugin.installed");
  assert.equal(installedEvent?.payload.id, id);
  assert.equal(installedEvent?.payload.actor, "test:install");
  assert.equal(installedEvent?.payload.manifestHash, installed.manifestHash);

  const activatedEvent = events.find(
    (event) => event.type === "plugin.activated" && event.payload.id === id,
  );
  assert.equal(activatedEvent?.actor, "test:activate");
  assert.equal(activatedEvent?.payload.manifestHash, installed.manifestHash);
});

test("activation refuses blocking findings and names them", () => {
  const id = "org.example.evil";
  install(id, 'eval("2 + 2");\n');

  assert.throws(
    () => store.activate(id, "test:activate"),
    (error: unknown) => {
      assert.ok(error instanceof PluginActivationError);
      assert.ok(
        error.findings.some(
          (finding) => finding.id === "dynamic-code" && finding.severity === "blocking",
        ),
      );
      assert.match(error.message, /Dynamic code evaluation/);
      return true;
    },
  );

  assert.equal(store.get(id)?.enabled, false);
});

test("activation refuses a manifest whose entry file is missing", () => {
  const id = "org.example.no-entry";
  writePlugin(id, null as unknown as string);
  fs.rmSync(path.join(pluginsDir, id, "main.js"), { force: true });
  const manifest = manifestSource(id);
  store.install({
    id,
    folder: id,
    manifestHash: sha256Hex(manifest),
    actor: "test:install",
  });

  assert.throws(
    () => store.activate(id, "test:activate"),
    (error: unknown) =>
      error instanceof PluginActivationError &&
      error.findings.some((finding) => finding.id === "entry-missing"),
  );
});

test("a changed manifest is reported as modified and must be re-activated", () => {
  const id = "org.example.modified";
  install(id, "export const value = 1;\n");
  store.activate(id, "test:activate");
  assert.equal(store.get(id)?.modified, false);

  const changed = manifestSource(id, { version: "1.0.1", name: "Changed name" });
  fs.writeFileSync(path.join(pluginsDir, id, "plugin.json"), changed, "utf8");

  const modified = store.get(id);
  assert.equal(modified?.modified, true);
  assert.equal(modified?.enabled, true);

  const reactivated = store.activate(id, "test:reactivate");
  assert.equal(reactivated.plugin.modified, false);
  assert.equal(reactivated.plugin.manifestHash, sha256Hex(changed));
});

test("removing an active plugin requires force", () => {
  const id = "org.example.force";
  install(id, "export const value = 1;\n");
  store.activate(id, "test:activate");

  assert.throws(
    () => store.remove(id, "test:remove"),
    (error: unknown) => error instanceof PluginStateError && /active/.test(error.message),
  );
  assert.equal(store.get(id)?.enabled, true);

  const removed = store.remove(id, "test:remove", { force: true });
  assert.equal(removed.enabled, true);
  assert.equal(store.get(id), null);
  assert.equal(fs.existsSync(path.join(pluginsDir, id)), false);
});

test("an oversized plugin.json is a blocking finding, not a read", () => {
  const id = "org.example.huge-manifest";
  const folder = path.join(pluginsDir, id);
  fs.mkdirSync(folder, { recursive: true });
  const giant = path.join(folder, "plugin.json");
  fs.writeFileSync(giant, "x".repeat(BUNDLE_LIMITS.maxFileBytes + 1), "utf8");
  store.install({
    id,
    folder: id,
    manifestHash: sha256Hex(manifestSource(id)),
    actor: "test:install",
  });

  const inspection = store.inspect(id);
  assert.equal(inspection.manifest, null);
  assert.equal(inspection.analysis.blocking, true);
  const finding = inspection.analysis.findings[0];
  assert.equal(finding?.id, "manifest-invalid");
  assert.match(finding?.detail ?? "", new RegExp(`larger than ${BUNDLE_LIMITS.maxFileBytes} bytes`));
});

test("installing the same id twice is refused", () => {
  const id = "org.example.duplicate";
  install(id, "export const value = 1;\n");

  assert.throws(
    () => install(id, "export const value = 2;\n"),
    /already installed/,
  );
});
