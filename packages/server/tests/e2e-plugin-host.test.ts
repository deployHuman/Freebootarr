/**
 * The plugin host, end to end through the real app.
 *
 * Every layer below this file is already tested: the wire has a parser, the
 * lifecycle store has transitions, and the supervisor has an in-memory child.
 * What no test could show was a request that starts a *real* process. This spec
 * installs a fixture plugin through the plugin routes, starts it through
 * `POST /api/plugins/:id/run`, and asserts the handshake completed — which can
 * only happen if `spawn(process.execPath, [entry])` actually ran the fixture
 * and it answered on its own stdout.
 *
 * `AppOptions.pluginHost` and the mount line are the coordinator's (they own
 * `app.ts`), so this file is written against that intended shape. Until the
 * mount lands the routes answer 404/405, and each test reports **pending** with
 * the missing registration named, rather than pretending a missing mount
 * passed.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { callJson, postJson, startE2eApp, type E2eApp } from "./e2e-support.js";

const FIXTURE_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "plugin-host",
);
const PLUGIN_ID = "org.example.host-fixture";
const FIXTURE_FILES = ["plugin.json", "main.mjs"] as const;

let app: E2eApp;
let pluginsDir: string;
let mounted = false;

function fixtureFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const name of FIXTURE_FILES) {
    files[name] = fs.readFileSync(path.join(FIXTURE_DIR, name), "utf8");
  }
  return files;
}

interface Skippable {
  skip(message?: string): void;
}

/**
 * The mount is the coordinator's edit to a contended file. A missing mount is
 * a pending registration, not a broken composition; the skip says which line
 * is missing so the report cannot be mistaken for a pass.
 */
function pendingMount(t: Skippable): boolean {
  if (mounted) return false;
  t.skip(
    "app.ts does not mount /api/plugins/host and /api/plugins/:id/{run,stop,host} yet " +
      "(AppOptions.pluginHost and handlePluginHost are the coordinator's registration)",
  );
  return true;
}

before(async () => {
  pluginsDir = fs.mkdtempSync(path.join(process.cwd(), ".tmp-plugin-host-e2e-"));
  app = await startE2eApp({ env: { FREEBOOTARR_PLUGINS_DIR: pluginsDir } });

  // `/api/plugins/host` is the probe: before this group it falls into the
  // plugin-admin `/api/plugins/:id` route and answers 405 (DELETE only), or a
  // bare 404 if nothing claims it. Either one means the router is not mounted.
  const probe = await callJson(app, "/api/plugins/host");
  if (probe.status === 404 || probe.status === 405) return;
  assert.equal(probe.status, 200, `GET /api/plugins/host answered ${probe.status}`);
  mounted = true;

  const installed = await postJson(app, "/api/plugins", { files: fixtureFiles() });
  assert.equal(installed.status, 201);
  assert.equal(installed.body.plugin.id, PLUGIN_ID);
  assert.equal(installed.body.plugin.enabled, false);
});

after(async () => {
  if (app !== undefined) {
    if (mounted) {
      // Best effort: a failed assertion must not leave a child alive.
      try {
        await postJson(app, `/api/plugins/${PLUGIN_ID}/stop`, {});
      } catch {
        // The server is about to close; the child is killed with its stdin.
      }
    }
    await app.close();
  }
  if (pluginsDir !== undefined) fs.rmSync(pluginsDir, { recursive: true, force: true });
});

test("an inactive plugin is refused with a code, not a 500", async (t) => {
  if (pendingMount(t)) return;

  const refused = await postJson(app, `/api/plugins/${PLUGIN_ID}/run`, {});
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error.details.code, "not-active");
  assert.match(refused.body.error.message, new RegExp(PLUGIN_ID));

  // The refusal is a state on the same route, which is the point: there is no
  // silent disable and no error that only exists in a log line.
  const status = await callJson(app, `/api/plugins/${PLUGIN_ID}/host`);
  assert.equal(status.status, 200);
  assert.equal(status.body.status.state, "refused");
  assert.equal(status.body.status.code, "not-active");

  const activated = await postJson(app, `/api/plugins/${PLUGIN_ID}/activate`, {});
  assert.equal(activated.status, 200);
  assert.equal(activated.body.plugin.enabled, true);
});

test("run starts the fixture as a real process and reports its registration", async (t) => {
  if (pendingMount(t)) return;

  const started = await postJson(app, `/api/plugins/${PLUGIN_ID}/run`, {});
  assert.equal(started.status, 201);
  assert.equal(started.body.status.id, PLUGIN_ID);
  assert.equal(started.body.status.state, "ready");
  assert.equal(started.body.status.code, null);
  assert.equal(started.body.status.reason, null);
  assert.equal(started.body.status.restarts, 0);

  assert.equal(started.body.status.registrations.length, 1);
  const registration = started.body.status.registrations[0];
  assert.equal(registration.kind, "scorer");
  assert.equal(registration.id, PLUGIN_ID);
  assert.equal(registration.mediaType, "movie");
  assert.equal(registration.component, "host_fixture");

  const listed = await callJson(app, "/api/plugins/host");
  assert.equal(listed.status, 200);
  const row = (listed.body.plugins as { id: string; state: string; restarts: number }[]).find(
    (candidate) => candidate.id === PLUGIN_ID,
  );
  assert.ok(row, "a started plugin is listed by the host route");
  assert.equal(row.state, "ready");
  assert.equal(row.restarts, 0);

  const one = await callJson(app, `/api/plugins/${PLUGIN_ID}/host`);
  assert.equal(one.status, 200);
  assert.equal(one.body.status.state, "ready");
});

test("stop ends the process and a stopped plugin is a state, not a 404", async (t) => {
  if (pendingMount(t)) return;

  const stopped = await postJson(app, `/api/plugins/${PLUGIN_ID}/stop`, {});
  assert.equal(stopped.status, 200);
  assert.equal(stopped.body.status.state, "stopped");
  assert.equal(stopped.body.status.code, null);

  const one = await callJson(app, `/api/plugins/${PLUGIN_ID}/host`);
  assert.equal(one.status, 200, "absence of a live process is a state");
  assert.equal(one.body.status.state, "stopped");

  // Stopping twice is a no-op, not an error: the caller cannot know a plugin
  // already exited, and a retried stop must not fail.
  const again = await postJson(app, `/api/plugins/${PLUGIN_ID}/stop`, {});
  assert.equal(again.status, 200);
  assert.equal(again.body.status.state, "stopped");
});

test("an unknown plugin is a conflict with a code, and a bad id is a 404", async (t) => {
  if (pendingMount(t)) return;

  const unknown = await postJson(app, "/api/plugins/org.example.missing/run", {});
  assert.equal(unknown.status, 409);
  assert.equal(unknown.body.error.details.code, "not-installed");

  const malformed = await postJson(app, "/api/plugins/NotAnId/run", {});
  assert.equal(malformed.status, 404);
});

test("a read where the route wants a POST is a 405 naming the verb", async (t) => {
  if (pendingMount(t)) return;

  const wrong = await callJson(app, `/api/plugins/${PLUGIN_ID}/run`);
  assert.equal(wrong.status, 405);
  assert.match(wrong.headers.get("allow") ?? "", /\bPOST\b/);
});
