/**
 * `POST /api/plugins/validate`, through the real app.
 *
 * `plugins validate` was the one command in the registry that could not run:
 * it parsed the manifest locally and then asked the server for the analysis
 * that `install` performs, and no route answered. The route now exists, and
 * the property worth proving is the negative one — a validate must leave
 * nothing behind. A bundle is analysed and the plugins directory is unchanged:
 * no folder, no state record, no entry in the listing.
 *
 * The fixtures are read from `fixtures/plugin-host`, which the host spec already
 * owns; this file only cares that the bundle is a valid one.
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

let app: E2eApp;
let pluginsDir: string;

before(async () => {
  app = await startE2eApp();
  const listing = await callJson(app, "/api/plugins");
  assert.equal(listing.status, 200, JSON.stringify(listing.body));
  pluginsDir = String(listing.body.dir);
  // The directory is created on first install, not at boot; a validate must
  // work before any plugin exists.
  fs.mkdirSync(pluginsDir, { recursive: true });
});

after(async () => {
  await app.close();
});

function fixtureFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const name of ["plugin.json", "main.mjs"]) {
    files[name] = fs.readFileSync(path.join(FIXTURE_DIR, name), "utf8");
  }
  return files;
}

test("a valid bundle is analysed and nothing is installed", async () => {
  const before = new Set(fs.readdirSync(pluginsDir));

  const validated = await postJson(app, "/api/plugins/validate", {
    files: fixtureFiles(),
  });

  assert.equal(validated.status, 200, JSON.stringify(validated.body));
  assert.equal(validated.body.manifest.id, "org.example.host-fixture");
  assert.equal(validated.body.installed, false);
  assert.equal(typeof validated.body.analysis.risk, "string");
  assert.equal(Array.isArray(validated.body.analysis.findings), true);

  const after = new Set(fs.readdirSync(pluginsDir));
  assert.deepEqual([...after].sort(), [...before].sort(), "no folder was written");

  const listing = await callJson(app, "/api/plugins");
  const ids = (listing.body.plugins as { manifest: { id: string } | null }[])
    .map((plugin) => plugin.manifest?.id)
    .filter((id) => id !== undefined);
  assert.deepEqual(ids, [], "validate does not add a plugin to the listing");
});

test("a bundle whose manifest does not parse is refused with its path", async () => {
  const files = fixtureFiles();
  files["plugin.json"] = JSON.stringify({ id: "org.example.broken" });

  const refused = await postJson(app, "/api/plugins/validate", { files });

  assert.equal(refused.status, 400, JSON.stringify(refused.body));
  assert.match(
    String(refused.body.error.message),
    /name/,
    "the refusal names the field the manifest is missing",
  );
});

test("a bundle that escapes its folder is refused before anything is analysed", async () => {
  const files = fixtureFiles();
  files["../escape.mjs"] = "export const nothing = true;";

  const refused = await postJson(app, "/api/plugins/validate", { files });

  assert.equal(refused.status, 400, JSON.stringify(refused.body));
  assert.equal(fs.existsSync(path.join(pluginsDir, "..", "escape.mjs")), false);
});

test("validate answers 405 to a read, because it takes a body", async () => {
  const read = await callJson(app, "/api/plugins/validate");
  assert.equal(read.status, 405);
});
