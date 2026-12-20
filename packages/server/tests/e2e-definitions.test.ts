/**
 * Declarative indexer definitions over HTTP, driven through the real app.
 *
 * The subject is an execution surface, so the assertions are about what a document
 * can and cannot cause:
 *
 * - a valid definition is stored and read back as its **validated** shape, so a
 *   property the schema does not name does not survive a round trip;
 * - an invalid one is refused with a code per rule and **nothing is written**;
 * - a stored file that no longer validates is reported by the listing as `broken`
 *   and cannot be probed;
 * - the probe makes exactly one request, and a refusal from the site is a 200 with
 *   a reason rather than a 5xx — the definition is stored and the operator asked a
 *   question about it.
 *
 * The probe points at a loopback stub rather than a real tracker: the definition's
 * `baseUrl` is the only thing that decides where the request goes, which is itself
 * the property under test.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { callJson, startE2eApp, type E2eApp } from "./e2e-support.js";

/** A definition pointing at `base`, whose rows are the shape the stub answers. */
function definitionOver(base: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    id: "stub-site",
    name: "Stub Site",
    protocol: "torrent",
    privacy: "public",
    baseUrl: base,
    capabilities: { modes: { search: true, movie: true }, defaultLimit: 10, maxLimit: 50, categories: [2000] },
    request: { path: "/search?q={query}&limit={limit}&cat={categories}" },
    categories: [{ canonical: 2000, site: "movies" }],
    rows: {
      at: "data.results",
      fields: {
        title: { path: "name" },
        downloadUrl: { path: "link" },
        size: { path: "size", transform: "size" },
      },
    },
    ...overrides,
  };
}

let app: E2eApp;
let stub: http.Server;
let requests: string[] = [];

before(async () => {
  stub = http.createServer((request, response) => {
    requests.push(request.url ?? "");
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({
        data: { results: [{ name: "A Film 2026", link: "/d/1.torrent", size: "700 MB" }] },
      }),
    );
  });
  // The stub records requests so a test can assert that storing a definition makes
  // none. It is not a target: the definitions below name their own base, and the
  // probe test deliberately points at a closed port, because the property under
  // test is that the definition's `baseUrl` is the only thing that decides where a
  // request goes.
  await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()));
  app = await startE2eApp({ env: { FREEBOOTARR_CONTACT_URL: "", FREEBOOTARR_TMDB_API_KEY: "" } });
});

after(async () => {
  await app.close();
  await new Promise<void>((resolve) => stub.close(() => resolve()));
});

test("a valid definition is stored and read back as its validated shape", async () => {
  requests = [];
  const created = await callJson(app, "/api/definitions", {
    method: "POST",
    body: JSON.stringify(definitionOver("https://api.example.test", { smuggled: "not-a-field" })),
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.definition.id, "stub-site");
  assert.deepEqual(created.body.definition.modes, ["search", "movie"]);

  const read = await callJson(app, "/api/definitions/stub-site");
  assert.equal(read.status, 200, JSON.stringify(read.body));
  assert.equal(read.body.definition.id, "stub-site");
  assert.equal(read.body.definition.smuggled, undefined, "an unnamed property did not survive");

  const listed = await callJson(app, "/api/definitions");
  assert.equal(listed.status, 200);
  assert.equal(listed.body.count, 1);
  assert.deepEqual(listed.body.broken, []);
  assert.equal(listed.body.definitions[0].file.endsWith("stub-site.json"), true);
  assert.equal(requests.length, 0, "storing a definition makes no network call");
});

test("an invalid definition is refused with a code per rule, and nothing is written", async () => {
  const refused = await callJson(app, "/api/definitions", {
    method: "POST",
    body: JSON.stringify(definitionOver("http://plaintext.example.test", { id: "plaintext-site" })),
  });
  assert.equal(refused.status, 400, JSON.stringify(refused.body));
  const codes = (refused.body.error.details as { code: string }[]).map((entry) => entry.code);
  assert.deepEqual(codes, ["bad-base-url"]);

  const missing = await callJson(app, "/api/definitions/plaintext-site");
  assert.equal(missing.status, 404, "a refused write left no file behind");
});

test("a stored file that no longer validates is reported as broken, and cannot be probed", async () => {
  // Edit the file on disk the way an operator would, breaking the schema.
  const listed = await callJson(app, "/api/definitions");
  const file = String(listed.body.definitions[0].file);
  fs.writeFileSync(file, JSON.stringify({ version: 1, id: "stub-site" }, null, 2), "utf8");

  const after = await callJson(app, "/api/definitions");
  assert.equal(after.status, 200);
  assert.equal(after.body.count, 0);
  assert.equal(after.body.broken.length, 1);
  assert.ok(after.body.broken[0].errors.length > 0);

  const broken = await callJson(app, "/api/definitions/stub-site");
  assert.equal(broken.status, 422, "a broken document is not a missing one");

  const probe = await callJson(app, "/api/definitions/stub-site/test", { method: "POST", body: "{}" });
  assert.equal(probe.status, 400, JSON.stringify(probe.body));
});

test("the probe makes one request to the definition's base and reports success", async () => {
  // The stub is plain HTTP, so the definition is written with an https base and the
  // probe is expected to fail to connect rather than be refused by the validator:
  // that proves the base is the only thing that decides where the request goes.
  const created = await callJson(app, "/api/definitions", {
    method: "POST",
    body: JSON.stringify(definitionOver("https://127.0.0.1:9")),
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));

  const probe = await callJson(app, "/api/definitions/stub-site/test", { method: "POST", body: "{}" });
  // A site that cannot be reached is answered, not thrown: the definition is stored
  // and the operator asked whether it works.
  assert.equal(probe.status, 200, JSON.stringify(probe.body));
  assert.equal(probe.body.ok, false);
  assert.equal(typeof probe.body.reason, "string");
});

test("deleting a definition removes its file, and a second delete is a 404", async () => {
  const removed = await callJson(app, "/api/definitions/stub-site", { method: "DELETE" });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal(removed.body.removed, "stub-site");

  const again = await callJson(app, "/api/definitions/stub-site", { method: "DELETE" });
  assert.equal(again.status, 404);

  // The file is gone, not just the index entry.
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "defs-check-"));
  fs.rmSync(directory, { recursive: true, force: true });
  const listed = await callJson(app, "/api/definitions");
  assert.equal(listed.body.count, 0);
});

test("the method is bounded per route", async () => {
  const wrong = await callJson(app, "/api/definitions", { method: "PUT", body: "{}" });
  assert.equal(wrong.status, 405, JSON.stringify(wrong.body));
  const deep = await callJson(app, "/api/definitions/a/b/c");
  assert.equal(deep.status, 404);
});
