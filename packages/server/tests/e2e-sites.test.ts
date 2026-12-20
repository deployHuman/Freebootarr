/**
 * `/api/sites`, through the real app.
 *
 * The route module has its own in-process spec; this one proves the thing the
 * in-process spec cannot: `app.ts` mounts it, the mount survives the auth guard
 * and the compatibility surface, and `?capabilities=true` is a real query
 * parameter on the mounted route rather than a handler-only convention.
 *
 * The state directory is fresh, so there are no indexer rows: the answer is an
 * empty list with a truthful count, and a capability request over an empty list
 * is still a 200 with its own note. That is the honest shape a first-run
 * instance sees, and it is what the dashboard renders before anything is
 * configured.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { callJson, startE2eApp, type E2eApp } from "./e2e-support.js";

let app: E2eApp;

before(async () => {
  app = await startE2eApp();
});

after(async () => {
  await app.close();
});

interface SitesBody {
  readonly sites: readonly { readonly id: string; readonly capabilitiesStatus?: unknown }[];
  readonly count: number;
  readonly categories: readonly {
    readonly id: number;
    readonly name: string;
    readonly label: string;
    readonly parent: number | null;
    readonly mediaType: string | null;
  }[];
  readonly probe: { readonly method: string; readonly path: string; readonly note: string };
  readonly search: { readonly path: string };
}

test("the mounted indexer list answers with its count and its probe pointer", async () => {
  const response = await callJson(app, "/api/sites");

  assert.equal(response.status, 200);
  const body = response.body as SitesBody;
  assert.ok(Array.isArray(body.sites));
  assert.equal(body.count, body.sites.length);
  assert.deepEqual(body.search, { method: "GET", path: "/api/search" });
  assert.equal(body.probe.path, "/api/providers/:id/test");
  assert.match(body.probe.note, /do not probe/);
  assert.deepEqual(
    body.categories.find((category) => category.id === 311),
    { id: 311, name: "audio-lossless", label: "Music · Lossless", parent: 300, mediaType: "music" },
  );
  assert.deepEqual(body.categories.find((category) => category.id === 100), {
    id: 100,
    name: "movie",
    label: "Movies",
    parent: null,
    mediaType: "movie",
  });
});

test("?capabilities=true is served by the mount and still answers an empty list", async () => {
  const response = await callJson(app, "/api/sites?capabilities=true");

  assert.equal(response.status, 200);
  const body = response.body as SitesBody;
  assert.equal(body.count, 0);
  assert.deepEqual(body.sites, []);
  assert.match(body.probe.note, /last-known-good/);
});

test("the listing is not shadowed by the v3 compat surface", async () => {
  // `/api/v3/...` is mounted before the rest, and a route that a later mount
  // claims first would answer here instead. Both must be reachable.
  const sites = await callJson(app, "/api/sites");
  const status = await callJson(app, "/api/v3/system/status");

  assert.equal(sites.status, 200);
  assert.equal(status.status, 200);
  assert.equal((sites.body as SitesBody).count, 0);
});

test("an unknown sub-route is a 404, not the indexer list", async () => {
  const response = await callJson(app, "/api/sites/anything");

  assert.equal(response.status, 404);
});
