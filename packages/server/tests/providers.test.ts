/**
 * The provider routes, mounted the way `app.ts` will mount them.
 *
 * The registry is imported from the core source tree rather than from
 * `@freebootarr/core` because the package barrel does not export it yet; the
 * barrel line is owned by another workstream and is reported with this group.
 * Importing both the barrel and the registry would create two `db.ts`
 * singletons over one file, so this test uses one graph: the source tree.
 *
 * Every transport is injected. The HTTP server below is the test's own loopback
 * listener, not a provider.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-provider-routes-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.FREEBOOTARR_PROVIDER_KEY;
delete process.env.OVERTURE_PROVIDER_KEY;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("../../core/src/index.js");
type Registry = typeof import("../../core/src/registry/index.js");
type IndexerFetchLike = import("../../core/src/indexers/torznab.js").IndexerFetchLike;

let core: Core;
let registry: Registry;
let server: http.Server;
let base: string;

const API_KEY = "server-test-key-0123456789";
const PASSWORD = "server-test-password-0123456789";

const CAPS = `<?xml version="1.0" encoding="UTF-8"?>
<caps>
  <server version="1.0" title="Fixture"/>
  <limits max="80" default="40"/>
  <searching>
    <search available="yes" supportedParams="q"/>
    <tv-search available="yes" supportedParams="q,season,ep"/>
    <movie-search available="no" supportedParams="q"/>
    <music-search available="no" supportedParams="q"/>
  </searching>
  <categories>
    <category id="5000" name="TV"/>
  </categories>
</caps>`;

function capsFetch(hits: string[]): IndexerFetchLike {
  return async (input) => {
    const url = String(input);
    hits.push(url);
    if (url.includes("denied.example")) return new Response("denied", { status: 401 });
    return new Response(CAPS, { status: 200, headers: { "content-type": "application/xml" } });
  };
}

before(async () => {
  core = await import("../../core/src/index.js");
  core.migrate();
  registry = await import("../../core/src/registry/index.js");

  const routes = await import("../src/providers.js");
  const httpModule = await import("../src/http.js");

  const hits: string[] = [];
  const backend = new registry.ProviderService({
    clock: () => "2026-12-04T20:00:00.000Z",
    actor: "ui:local",
    logger: (await import("../../core/src/logs/root.js")).NOOP_LOGGER,
    instantiate: { fetch: capsFetch(hits), now: () => 0 },
  });

  const listener: http.RequestListener = (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    void routes
      .handleProviders(request, response, url, url.pathname, request.method ?? "GET", {
        backend,
      })
      .then((handled) => {
        if (handled || response.headersSent) return;
        httpModule.send(response, 404, { error: { message: "not found" } });
      })
      .catch((error: unknown) => {
        if (response.headersSent) {
          response.destroy();
          return;
        }
        if (error instanceof httpModule.HttpError) {
          httpModule.send(response, error.status, {
            error: {
              message: error.message,
              ...(error.details === undefined ? {} : { details: error.details }),
            },
          });
          return;
        }
        httpModule.send(response, 500, { error: { message: "internal error" } });
      });
  };

  server = http.createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  core.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

interface Reply {
  status: number;
  text: string;
  data: any;
}

async function call(route: string, init?: RequestInit): Promise<Reply> {
  const response = await fetch(`${base}${route}`, init);
  const text = await response.text();
  let data: unknown = null;
  try {
    data = JSON.parse(text) as unknown;
  } catch {
    data = text;
  }
  return { status: response.status, text, data };
}

function post(route: string, body: unknown): Promise<Reply> {
  return call(route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("create, list, get and update through the routes never echo a secret", async () => {
  const created = await post("/api/providers", {
    id: "route-qbt",
    kind: "download-client",
    implementation: "qbittorrent",
    name: "Route qBittorrent",
    settings: { baseUrl: "http://client.example:8080", username: "admin" },
    secrets: { password: PASSWORD },
  });

  assert.equal(created.status, 201);
  assert.equal(created.data.provider.id, "route-qbt");
  assert.equal(created.data.provider.hasSecrets, true);
  assert.equal(created.text.includes(PASSWORD), false);
  assert.match(created.data.provider.secrets.password, /^••••/);

  const listed = await call("/api/providers");
  assert.equal(listed.status, 200);
  assert.equal(listed.data.count, 1);
  assert.equal(listed.text.includes(PASSWORD), false);

  const one = await call("/api/providers/route-qbt");
  assert.equal(one.status, 200);
  assert.equal(one.data.provider.kind, "download-client");

  const renamed = await call("/api/providers/route-qbt", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Renamed" }),
  });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.data.provider.name, "Renamed");
  assert.equal(renamed.data.provider.hasSecrets, true);
  assert.equal(renamed.text.includes(PASSWORD), false);
});

test("a Transmission instance round-trips through the same routes", async () => {
  const created = await post("/api/providers", {
    id: "route-transmission",
    kind: "download-client",
    implementation: "transmission",
    name: "Route Transmission",
    settings: {
      baseUrl: "http://transmission.example:9091",
      username: "admin",
      downloadDir: "/data/media",
    },
    secrets: { password: PASSWORD },
  });

  assert.equal(created.status, 201);
  assert.equal(created.data.provider.implementation, "transmission");
  assert.equal(created.data.provider.hasSecrets, true);
  assert.equal(created.text.includes(PASSWORD), false);

  const one = await call("/api/providers/route-transmission");
  assert.equal(one.status, 200);
  assert.equal(one.data.provider.settings.downloadDir, "/data/media");
  assert.equal(one.text.includes(PASSWORD), false);
});

test("the implementations route says what can be built", async () => {
  const all = await call("/api/providers/implementations");
  assert.equal(all.status, 200);
  assert.ok(all.data.implementations.some((entry: any) => entry.id === "qbittorrent"));
  assert.ok(all.data.implementations.some((entry: any) => entry.id === "torznab"));

  const clients = await call("/api/providers/implementations?kind=download-client");
  assert.deepEqual(
    clients.data.implementations.map((entry: any) => entry.id),
    ["qbittorrent", "sabnzbd", "transmission", "deluge", "rtorrent", "aria2"],
  );

  const unknown = await call("/api/providers/implementations?kind=tracker");
  assert.equal(unknown.status, 400);
  assert.equal(unknown.data.error.details.field, "kind");
});

test("a refusal is a 400 whose details name the field, and a duplicate is a 409", async () => {
  const refused = await post("/api/providers", {
    id: "route-bad",
    kind: "download-client",
    implementation: "qbittorrent",
    name: "No URL",
    settings: {},
  });

  assert.equal(refused.status, 400);
  assert.equal(
    refused.data.error.details.errors.some((entry: any) => entry.field === "settings.baseUrl"),
    true,
  );

  const missingKind = await post("/api/providers", {
    id: "route-kindless",
    implementation: "qbittorrent",
    name: "No kind",
    settings: { baseUrl: "http://client.example" },
  });
  assert.equal(missingKind.status, 400);
  assert.equal(
    missingKind.data.error.details.errors.some((entry: any) => entry.field === "kind"),
    true,
  );

  const duplicate = await post("/api/providers", {
    id: "route-qbt",
    kind: "download-client",
    implementation: "qbittorrent",
    name: "Duplicate",
    settings: { baseUrl: "http://other.example" },
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.data.error.details.field, "id");

  const notObject = await call("/api/providers", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "[]",
  });
  assert.equal(notObject.status, 400);
});

test("enable and disable are POST actions; a bad method is a 405", async () => {
  const disabled = await post("/api/providers/route-qbt/disable", {});
  assert.equal(disabled.status, 200);
  assert.equal(disabled.data.provider.enabled, false);

  const enabled = await post("/api/providers/route-qbt/enable", {});
  assert.equal(enabled.status, 200);
  assert.equal(enabled.data.provider.enabled, true);

  const wrongMethod = await call("/api/providers/route-qbt/test");
  assert.equal(wrongMethod.status, 405);
  assert.match(wrongMethod.text, /method GET is not allowed/);

  const wrongCollectionMethod = await call("/api/providers", { method: "PUT" });
  assert.equal(wrongCollectionMethod.status, 405);
});

test("test-connection reports an indexer's capabilities and scrubs a failure", async () => {
  const created = await post("/api/providers", {
    id: "route-indexer",
    kind: "site",
    implementation: "torznab",
    name: "Route indexer",
    settings: { baseUrl: "https://idx.example/api" },
    secrets: { apiKey: API_KEY },
  });
  assert.equal(created.status, 201);

  const ok = await post("/api/providers/route-indexer/test", {});
  assert.equal(ok.status, 200);
  assert.equal(ok.data.result.ok, true);
  assert.equal(ok.data.result.kind, "indexer");
  assert.deepEqual(ok.data.result.capabilities.limits, { max: 80, default: 40 });
  assert.deepEqual(ok.data.result.capabilities.categories, [200]);
  assert.equal(ok.text.includes(API_KEY), false);

  // The same transport refuses a different host, so the failure path is
  // observed through the route rather than by calling the service directly.
  const denied = await post("/api/providers", {
    id: "route-indexer-denied",
    kind: "site",
    implementation: "torznab",
    name: "Denied indexer",
    settings: { baseUrl: "https://denied.example/api" },
    secrets: { apiKey: API_KEY },
  });
  assert.equal(denied.status, 201);

  const failed = await post("/api/providers/route-indexer-denied/test", {});
  assert.equal(failed.status, 200);
  assert.equal(failed.data.result.ok, false);
  assert.equal(failed.data.result.code, "auth");
  assert.equal(failed.text.includes(API_KEY), false);
});

test("test-connection for an unknown provider and an unknown sub-route are 404s", async () => {
  const missing = await post("/api/providers/nope/test", {});
  assert.equal(missing.status, 404);

  const unknownSubRoute = await call("/api/providers/route-qbt/whatever");
  assert.equal(unknownSubRoute.status, 404);
});

test("delete is a tombstone and history still resolves the id", async () => {
  const created = await post("/api/providers", {
    id: "route-archive",
    kind: "site",
    implementation: "torznab",
    name: "Archive me",
    settings: { baseUrl: "https://idx.example/api" },
    secrets: { apiKey: API_KEY },
  });
  assert.equal(created.status, 201);

  const decision = core.recordDecision({
    mediaType: "tv",
    subjectKind: "provider",
    subjectId: "route-archive",
    subjectName: "Archive me",
    action: "search",
    outcome: "published",
  });

  const archived = await call("/api/providers/route-archive", { method: "DELETE" });
  assert.equal(archived.status, 200);
  assert.equal(archived.data.archived, true);
  assert.equal(archived.data.provider.archived, true);
  assert.equal(archived.data.provider.enabled, false);
  assert.equal(archived.data.provider.hasSecrets, false);
  assert.deepEqual(archived.data.provider.secrets, {});

  const stillReadable = await call("/api/providers/route-archive");
  assert.equal(stillReadable.status, 200);
  assert.equal(stillReadable.data.provider.archived, true);
  assert.equal(core.getDecision(decision.id)?.subjectId, "route-archive");

  const hidden = await call("/api/providers");
  assert.equal(
    hidden.data.providers.some((entry: any) => entry.id === "route-archive"),
    false,
  );
  const shown = await call("/api/providers?includeArchived=true");
  assert.equal(
    shown.data.providers.some((entry: any) => entry.id === "route-archive"),
    true,
  );

  const again = await call("/api/providers/route-archive", { method: "DELETE" });
  assert.equal(again.status, 200);
  assert.equal(again.data.provider.archivedAt, archived.data.provider.archivedAt);

  const edit = await call("/api/providers/route-archive", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Back" }),
  });
  assert.equal(edit.status, 409);
  assert.equal(edit.data.error.details.providerId, "route-archive");

  const reuse = await post("/api/providers", {
    id: "route-archive",
    kind: "site",
    implementation: "torznab",
    name: "Reuse",
    settings: { baseUrl: "https://idx.example/api" },
  });
  assert.equal(reuse.status, 409);
});


