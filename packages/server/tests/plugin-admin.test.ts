import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";

const workspace = fs.mkdtempSync(path.join(process.cwd(), ".tmp-plugin-admin-"));
const pluginsDir = path.join(workspace, "plugins");
process.env.OVERTURE_STATE_DIR = workspace;
process.env.FREEBOOTARR_PLUGINS_DIR = pluginsDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("@freebootarr/core");

let core: Core;
let server: http.Server;
let base: string;

before(async () => {
  core = await import("@freebootarr/core");
  core.migrate();

  const { createApp } = await import("../src/app.js");
  const app = createApp({ uiDir: null });
  server = http.createServer((request, response) => {
    void app(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  const address = server.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  core.closeDb();
  fs.rmSync(workspace, { recursive: true, force: true });
});

async function call(
  route: string,
  init?: RequestInit,
): Promise<{ status: number; data: any }> {
  const response = await fetch(`${base}${route}`, init);
  const data = (await response.json());
  return { status: response.status, data };
}

function post(route: string, body: unknown): Promise<{ status: number; data: any }> {
  return call(route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function remove(route: string): Promise<{ status: number; data: any }> {
  return call(route, { method: "DELETE" });
}

function files(
  id: string,
  source: string,
  overrides: Record<string, unknown> = {},
): Record<string, string> {
  return {
    "plugin.json": JSON.stringify({
      id,
      name: "Admin test plugin",
      version: "1.0.0",
      coreApi: core.CORE_API,
      entry: "main.js",
      kinds: ["scorer"],
      mediaTypes: ["movie"],
      components: ["example_component"],
      ...overrides,
    }),
    "main.js": source,
  };
}

function found(data: any, folder: string): any {
  return data.plugins.find((plugin: any) => plugin.folder === folder);
}

test("install stores a plugin deactivated and returns the analysis", async () => {
  const { status, data } = await post("/api/plugins", {
    files: files("org.example.bad", 'eval("2 + 2");\n'),
  });

  assert.equal(status, 201);
  assert.equal(data.plugin.id, "org.example.bad");
  assert.equal(data.plugin.enabled, false);
  assert.equal(data.analysis.blocking, true);
  assert.equal(data.analysis.risk, "high");
  assert.ok(
    data.analysis.findings.some(
      (finding: any) => finding.id === "dynamic-code" && finding.severity === "blocking",
    ),
  );

  const listed = await call("/api/plugins");
  assert.equal(listed.status, 200);
  const entry = found(listed.data, "org.example.bad");
  assert.equal(entry.installed, true);
  assert.equal(entry.enabled, false);
  assert.equal(entry.modified, false);
  assert.equal(entry.risk, "high");
  assert.equal(entry.blocking, true);
  assert.ok(entry.findings.some((finding: any) => finding.id === "dynamic-code"));
  assert.deepEqual(entry.grants, {
    network: [],
    readPaths: [],
    writePaths: [],
    secrets: [],
    events: [],
  });
});

test("activation of a bad plugin is refused with the findings listed", async () => {
  const { status, data } = await post("/api/plugins/org.example.bad/activate", {});

  assert.equal(status, 400);
  assert.match(data.error.message, /activation refused/);
  assert.ok(
    data.error.details.findings.some((finding: any) => finding.id === "dynamic-code"),
  );

  const listed = await call("/api/plugins");
  assert.equal(found(listed.data, "org.example.bad").enabled, false);
});

test("activate, refuse deletion while active, then force delete", async () => {
  const installed = await post("/api/plugins", {
    files: files("org.example.good", "export function rate(input) { return input; }\n"),
  });
  assert.equal(installed.status, 201);
  assert.equal(installed.data.analysis.blocking, false);
  assert.equal(installed.data.analysis.risk, "low");
  assert.equal(installed.data.plugin.enabled, false);

  const activated = await post("/api/plugins/org.example.good/activate", {});
  assert.equal(activated.status, 200);
  assert.equal(activated.data.plugin.enabled, true);
  assert.equal(activated.data.analysis.blocking, false);

  const listed = await call("/api/plugins");
  const entry = found(listed.data, "org.example.good");
  assert.equal(entry.enabled, true);
  assert.equal(entry.modified, false);
  assert.equal(entry.risk, "low");
  assert.equal(entry.blocking, false);
  assert.deepEqual(entry.findings, []);

  const entryInstalled = found(listed.data, "org.example.good");
  assert.equal(entryInstalled.installed, true);

  const analysis = await call("/api/plugins/org.example.good/analysis");
  assert.equal(analysis.status, 200);
  assert.equal(analysis.data.id, "org.example.good");
  assert.equal(analysis.data.analysis.risk, "low");
  assert.equal(analysis.data.manifest.id, "org.example.good");

  const refused = await remove("/api/plugins/org.example.good");
  assert.equal(refused.status, 400);
  assert.match(refused.data.error.message, /active/);

  const forced = await remove("/api/plugins/org.example.good?force=true");
  assert.equal(forced.status, 200);
  assert.equal(forced.data.removed.id, "org.example.good");
  assert.equal(forced.data.removed.forced, true);
  assert.equal(fs.existsSync(path.join(pluginsDir, "org.example.good")), false);

  const afterRemoval = await call("/api/plugins");
  assert.equal(found(afterRemoval.data, "org.example.good"), undefined);
});

test("deactivate then delete without force records every transition", async () => {
  const installed = await post("/api/plugins", {
    files: files("org.example.cycle", "export const value = 1;\n"),
  });
  assert.equal(installed.status, 201);

  const activated = await post("/api/plugins/org.example.cycle/activate", {});
  assert.equal(activated.status, 200);

  const deactivated = await post("/api/plugins/org.example.cycle/deactivate", {});
  assert.equal(deactivated.status, 200);
  assert.equal(deactivated.data.plugin.enabled, false);

  const removed = await remove("/api/plugins/org.example.cycle");
  assert.equal(removed.status, 200);
  assert.equal(removed.data.removed.forced, false);

  const events = core.listEvents({ limit: 1000 });
  for (const type of [
    "plugin.installed",
    "plugin.activated",
    "plugin.deactivated",
    "plugin.removed",
  ]) {
    const event = events.find(
      (entry) => entry.type === type && entry.payload.id === "org.example.cycle",
    );
    assert.ok(event, `missing ${type}`);
    assert.equal(event?.actor, "ui:local");
    assert.equal(typeof event?.payload.manifestHash, "string");
  }
});

test("a manually dropped folder is not installed but can still be analysed", async () => {
  const folder = path.join(pluginsDir, "manual-plugin");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(
    path.join(folder, "plugin.json"),
    JSON.stringify({
      id: "org.example.manual",
      name: "Manual plugin",
      version: "1.0.0",
      coreApi: core.CORE_API,
      entry: "main.js",
      kinds: ["scorer"],
      mediaTypes: ["movie"],
      components: ["example_component"],
    }),
    "utf8",
  );
  fs.writeFileSync(path.join(folder, "main.js"), "export const value = 1;\n", "utf8");

  const listed = await call("/api/plugins");
  const entry = found(listed.data, "manual-plugin");
  assert.equal(entry.installed, false);
  assert.equal(entry.enabled, false);

  const analysis = await call("/api/plugins/org.example.manual/analysis");
  assert.equal(analysis.status, 200);
  assert.equal(analysis.data.folder, "manual-plugin");
  assert.equal(analysis.data.manifest.id, "org.example.manual");

  const activate = await post("/api/plugins/org.example.manual/activate", {});
  assert.equal(activate.status, 404);
});

test("bad bundles, duplicate installs and unsafe ids are refused", async () => {
  const noManifest = await post("/api/plugins", {
    files: { "main.js": "export const value = 1;\n" },
  });
  assert.equal(noManifest.status, 400);
  assert.equal(noManifest.data.error.details.path, "plugin.json");

  const traversal = await post("/api/plugins", {
    files: {
      ...files("org.example.traversal", "export const value = 1;\n"),
      "../escape.js": "x",
    },
  });
  assert.equal(traversal.status, 400);

  const duplicate = await post("/api/plugins", {
    files: files("org.example.bad", "export const value = 1;\n"),
  });
  assert.equal(duplicate.status, 400);
  assert.match(duplicate.data.error.message, /already exists/);

  const unsafeId = await remove("/api/plugins/Not.An.Id");
  assert.equal(unsafeId.status, 404);

  const unknown = await post("/api/plugins/org.example.unknown/activate", {});
  assert.equal(unknown.status, 404);

  const unknownAnalysis = await call("/api/plugins/org.example.unknown/analysis");
  assert.equal(unknownAnalysis.status, 404);
});
