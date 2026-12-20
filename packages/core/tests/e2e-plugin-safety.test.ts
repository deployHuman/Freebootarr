/**
 * The plugin gate end to end: bundle → state → activation → scoped context.
 *
 * Each step is public surface: a bundle is materialised, the state store
 * records it, activation re-reads the manifest and runs the static gate, and
 * the context enforces the granted network hosts at call time. The test never
 * loads plugin code; the gate and the context are what is being proven.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), ".e2e-plugin-safety-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("../src/index.js");

let core: Core;
let store: InstanceType<Core["PluginStateStore"]>;
let pluginsDir: string;

before(async () => {
  const { migrate } = await import("../src/migrations.js");
  migrate();
  core = await import("../src/index.js");
  pluginsDir = path.join(stateDir, "plugins");
  store = new core.PluginStateStore({ dir: pluginsDir });
});

after(() => {
  core?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function manifestSource(id: string, overrides: Record<string, unknown> = {}): string {
  return JSON.stringify(
    {
      id,
      name: "E2E scorer",
      version: "1.0.0",
      coreApi: core.CORE_API,
      entry: "main.js",
      kinds: ["scorer"],
      mediaTypes: ["movie"],
      components: ["preferred_edition"],
      ...overrides,
    },
    null,
    2,
  );
}

function installBundle(
  id: string,
  files: Record<string, string>,
  folder = id,
): ReturnType<Core["materialiseBundle"]> {
  const materialised = core.materialiseBundle({ files, folder }, { dir: pluginsDir });
  const record = store.install({
    id,
    folder: materialised.folder,
    manifestHash: materialised.manifestHash,
    actor: "test:install",
  });
  assert.equal(record.id, id);
  assert.equal(record.enabled, false);
  return materialised;
}

test("a bundle whose source opens the database is refused with the blocking finding", () => {
  const id = "org.example.e2e-database";
  const materialised = installBundle(id, {
    "plugin.json": manifestSource(id, { name: "Database plugin" }),
    "main.js":
      'import { DatabaseSync } from "node:sqlite";\n' +
      'export const handle = new DatabaseSync("app.db");\n',
  });

  assert.throws(
    () => store.activate(id, "test:activate"),
    (error: unknown) => {
      assert.ok(error instanceof core.PluginActivationError);
      const blocking = error.findings.filter((finding) => finding.severity === "blocking");
      assert.ok(
        blocking.some((finding) => finding.id === "database-access"),
        "the activation error should name the blocking database finding",
      );
      assert.match(error.message, /Database access/);
      return true;
    },
  );

  const record = store.get(id);
  assert.equal(record?.enabled, false, "a refused activation leaves the plugin inactive");
  assert.equal(record?.activatedAt, null);
  assert.equal(record?.manifestHash, materialised.manifestHash);

  const receipts = core
    .listEvents({ type: "plugin.activated", limit: 1000 })
    .filter((event) => event.payload.id === id);
  assert.equal(receipts.length, 0, "a refused activation emits no activation event");
});

test("a declared scorer activates, records its hash, and an edit requires re-activation", async () => {
  const id = "org.example.e2e-scorer";
  const granted = { network: ["media.example"] };
  const materialised = installBundle(id, {
    "plugin.json": manifestSource(id, {
      name: "Edition scorer",
      capabilities: granted,
    }),
    "main.js":
      "export function score(candidate) {\n" +
      "  return candidate.preferredEditions > 0 ? 1 : 0;\n" +
      "}\n",
  });

  const activated = store.activate(id, "test:activate");
  assert.equal(activated.plugin.enabled, true);
  assert.equal(activated.plugin.modified, false);
  assert.equal(activated.analysis.blocking, false);
  assert.equal(activated.plugin.manifestHash, materialised.manifestHash);

  const manifestPath = path.join(pluginsDir, id, "plugin.json");
  const edited = manifestSource(id, {
    name: "Edition scorer (edited)",
    capabilities: granted,
  });
  fs.writeFileSync(manifestPath, edited, "utf8");

  const modified = store.get(id);
  assert.equal(modified?.modified, true, "an edited manifest is reported as modified");
  assert.equal(modified?.enabled, true, "an edit leaves the plugin enabled but flagged modified");
  assert.equal(
    modified?.manifestHash,
    materialised.manifestHash,
    "the recorded hash is still the one activation approved",
  );

  const reactivated = store.activate(id, "test:reactivate");
  assert.equal(reactivated.plugin.modified, false);
  assert.equal(reactivated.plugin.manifestHash, core.sha256Hex(edited));

  // The scoped context is built from the manifest as it now stands on disk.
  const inspection = store.inspect(id);
  assert.ok(inspection.manifest);

  const calls: string[] = [];
  const fakeFetch: typeof fetch = async (input) => {
    calls.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const context = core.createPluginContext(inspection.manifest, { fetch: fakeFetch });

  await assert.rejects(
    context.net.fetch("https://ungranted.test/items"),
    (error: unknown) => {
      assert.ok(error instanceof core.PluginCapabilityError);
      assert.equal(error.capability, "network");
      assert.match(error.message, /not granted/);
      return true;
    },
  );
  assert.deepEqual(calls, [], "the fake fetch must not be called for a refused host");

  await context.net.fetch("https://media.example/items");
  assert.deepEqual(calls, ["https://media.example/items"]);
});

test("a bundle that escapes its folder is refused without writing outside the plugins directory", () => {
  const escapeRoot = path.join(stateDir, "escape-case");
  const escapePlugins = path.join(escapeRoot, "plugins");
  fs.mkdirSync(escapePlugins, { recursive: true });
  const parentBefore = fs.readdirSync(escapeRoot).sort();

  assert.throws(
    () =>
      core.materialiseBundle(
        {
          files: {
            "plugin.json": manifestSource("org.example.e2e-escape"),
            "../escape.js": "export const escaped = true;\n",
          },
          folder: "org.example.e2e-escape",
        },
        { dir: escapePlugins },
      ),
    (error: unknown) => {
      assert.ok(error instanceof core.PluginBundleError);
      assert.equal(error.path, "../escape.js");
      return true;
    },
  );

  assert.deepEqual(fs.readdirSync(escapeRoot).sort(), parentBefore);
  assert.equal(fs.existsSync(path.join(escapeRoot, "escape.js")), false);
  assert.deepEqual(fs.readdirSync(escapePlugins), []);
});
