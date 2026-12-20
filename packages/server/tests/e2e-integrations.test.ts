/**
 * The integration-instance surface over HTTP, against a local Jellyfin stub.
 *
 * The router has no injectable transport (`handleIntegrations` builds its own
 * descriptor client), so the seam from the route's side is the base URL: the
 * spec starts a real HTTP stub on loopback and points the instance at it. That
 * is still a real request through the shared client, a real stored config file
 * and the real routes — no mock of the app.
 *
 * Four claims are pinned: a secret is accepted and never echoed, a stored
 * instance survives a metadata-only update with its secret intact, test and
 * refresh reach the upstream through the same route a person uses, and removal
 * is observable through the list.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import {
  callJson,
  deleteJson,
  postJson,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

const API_KEY = "jellyfin-e2e-key-0123456789";
const JELLYFIN_ITEM = {
  Id: "jellyfin-item-1",
  Name: "Arrival",
  Type: "Movie",
  ProductionYear: 2016,
  Path: "/media/Arrival (2016)/Arrival.mkv",
  ProviderIds: { Tmdb: "329865" },
};

interface StubState {
  readonly requests: string[];
  seenKey: string | null;
}

const stub: StubState = { requests: [], seenKey: null };

function json(response: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  });
  response.end(payload);
}

const listener: http.RequestListener = (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  stub.requests.push(`${request.method ?? "GET"} ${url.pathname}`);
  // The Jellyfin family signs with `Authorization: MediaBrowser Token="…"`;
  // Emby also documents `X-Emby-Token`. The stub accepts either, so this spec
  // tests the routes rather than one header's spelling.
  const emby = request.headers["x-emby-token"];
  const modern = request.headers.authorization;
  stub.seenKey =
    typeof emby === "string"
      ? emby
      : typeof modern === "string" && modern.startsWith("MediaBrowser Token=")
        ? JSON.parse(modern.slice("MediaBrowser Token=".length)) as string
        : null;

  if (stub.seenKey !== API_KEY) {
    json(response, 401, { error: "refused" });
    return;
  }

  if (request.method === "GET" && url.pathname === "/System/Info") {
    json(response, 200, { ServerName: "jellyfin-e2e", Version: "10.10.0" });
    return;
  }
  if (request.method === "POST" && url.pathname === "/Library/Refresh") {
    response.writeHead(204);
    response.end();
    return;
  }
  if (request.method === "GET" && url.pathname === "/Items") {
    json(response, 200, { Items: [JELLYFIN_ITEM] });
    return;
  }
  json(response, 404, { error: "not found" });
};

let app: E2eApp;
let stubServer: http.Server;
let baseUrl = "";

before(async () => {
  stubServer = http.createServer(listener);
  await new Promise<void>((resolve) => stubServer.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(stubServer.address() as { port: number }).port}`;
  app = await startE2eApp({
    // No environment fallback: the instance must be the stored one this spec
    // adds, not one synthesized from the test runner's environment.
    env: { JELLYFIN_URL: "", JELLYFIN_API_KEY: "" },
  });
});

after(async () => {
  await app.close();
  await new Promise<void>((resolve) => stubServer.close(() => resolve()));
});

test("the implementations route publishes descriptors and strips the factory", async () => {
  const answer = await callJson(app, "/api/integrations/implementations");
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  const body = answer.body as {
    implementations: {
      id: string;
      available: boolean;
      unavailableReason: string | null;
      secretLabel: string;
      capabilities: Record<string, boolean>;
      client?: unknown;
    }[];
  };
  const jellyfin = body.implementations.find((entry) => entry.id === "jellyfin");
  assert.ok(jellyfin !== undefined, "Jellyfin is listed");
  assert.equal(jellyfin.available, true);
  assert.equal(jellyfin.secretLabel, "api-key");
  assert.equal(jellyfin.capabilities.libraries, true);
  assert.equal("client" in jellyfin, false, "a factory is not a wire shape");

  const kodi = body.implementations.find((entry) => entry.id === "kodi");
  assert.ok(kodi !== undefined, "Kodi is listed so its gap can be explained");
  assert.equal(kodi.available, false);
  assert.equal(kodi.unavailableReason, "transport-not-supported");
  assert.equal("client" in kodi, false);

  const readOnly = await callJson(app, "/api/integrations/implementations", { method: "POST" });
  assert.equal(readOnly.status, 405);
});

test("add, list, test, refresh and search, with the secret never echoed", async () => {  const created = await postJson(app, "/api/integrations", {
    kind: "jellyfin",
    name: "Home Jellyfin",
    baseUrl,
    apiKey: API_KEY,
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const instance = created.body.instance;
  assert.equal(instance.kind, "jellyfin");
  assert.equal(instance.name, "Home Jellyfin");
  assert.equal(instance.baseUrl, baseUrl);
  assert.equal(instance.hasApiKey, true);
  assert.equal(instance.secretLabel, "api-key");
  assert.equal(instance.source, "stored");
  assert.equal("apiKey" in instance, false, "the write answer carries no secret");
  assert.equal(JSON.stringify(created.body).includes(API_KEY), false);

  const listed = await callJson(app, "/api/integrations");
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  assert.equal(listed.body.envFallback, false);
  assert.equal(listed.body.instances.length, 1);
  assert.equal(listed.body.instances[0].id, instance.id);
  assert.equal(JSON.stringify(listed.body).includes(API_KEY), false);

  const tested = await postJson(app, `/api/integrations/${instance.id}/test`, {});
  assert.equal(tested.status, 200, JSON.stringify(tested.body));
  assert.deepEqual(tested.body, { ok: true, kind: "jellyfin" });
  assert.ok(stub.requests.includes("GET /System/Info"));
  assert.equal(stub.seenKey, API_KEY, "the stored key reached the upstream header");

  const refreshed = await postJson(app, `/api/integrations/${instance.id}/refresh`, {});
  assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
  assert.deepEqual(refreshed.body, { ok: true, kind: "jellyfin" });
  assert.ok(stub.requests.includes("POST /Library/Refresh"));

  const searched = await callJson(
    app,
    `/api/integrations/${instance.id}/search?term=Arrival&limit=1`,
  );
  assert.equal(searched.status, 200, JSON.stringify(searched.body));
  assert.equal(searched.body.items.length, 1);
  assert.deepEqual(searched.body.items[0], {
    id: "jellyfin-item-1",
    name: "Arrival",
    type: "movie",
    productionYear: 2016,
    path: "/media/Arrival (2016)/Arrival.mkv",
    providerIds: { tmdb: "329865" },
  });
});

test("a metadata-only update keeps the stored secret usable", async () => {
  const listed = await callJson(app, "/api/integrations");
  const id = (listed.body.instances as { id: string }[])[0]?.id;
  assert.ok(id, "the instance from the previous test is still listed");

  const updated = await postJson(app, "/api/integrations", { id, name: "Cinema" });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.instance.name, "Cinema");
  assert.equal(updated.body.instance.hasApiKey, true);
  assert.equal(JSON.stringify(updated.body).includes(API_KEY), false);

  const again = await callJson(app, "/api/integrations");
  assert.equal(again.body.instances[0].name, "Cinema");

  // The omitted `apiKey` kept the stored one: the test route still signs in.
  const tested = await postJson(app, `/api/integrations/${id}/test`, {});
  assert.equal(tested.status, 200, JSON.stringify(tested.body));
  assert.equal(tested.body.ok, true);

  const removed = await deleteJson(app, `/api/integrations/${id}`);
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.deepEqual(removed.body, { removed: true, id });

  const empty = await callJson(app, "/api/integrations");
  assert.deepEqual(empty.body.instances, []);
  assert.equal(empty.body.envFallback, false);

  const twice = await deleteJson(app, `/api/integrations/${id}`);
  assert.equal(twice.status, 404, JSON.stringify(twice.body));
  assert.match(String(twice.body.error.message), /does not exist/);
});

test("the refusals name the field, the instance or the router that does own it", async () => {
  const badKind = await postJson(app, "/api/integrations", {
    kind: "not-a-server",
    name: "Plex",
    baseUrl,
    apiKey: "x",
  });
  assert.equal(badKind.status, 400, JSON.stringify(badKind.body));
  assert.match(String(badKind.body.error.message), /kind must be one of/);

  const noName = await postJson(app, "/api/integrations", {
    kind: "jellyfin",
    baseUrl,
    apiKey: API_KEY,
  });
  assert.equal(noName.status, 400, JSON.stringify(noName.body));
  assert.match(String(noName.body.error.message), /name/);

  const missing = await postJson(app, "/api/integrations", { id: "e2e-missing", name: "x" });
  assert.equal(missing.status, 404, JSON.stringify(missing.body));
  assert.match(String(missing.body.error.message), /does not exist/);

  const testedUnknown = await postJson(app, "/api/integrations/e2e-missing/test", {});
  assert.equal(testedUnknown.status, 404, JSON.stringify(testedUnknown.body));

  // A qBittorrent instance is not broken; the answer points at its router.
  const qbit = await postJson(app, "/api/integrations", {
    kind: "qbittorrent",
    name: "qBittorrent",
    baseUrl: "http://127.0.0.1:1",
    apiKey: "qb-password",
  });
  assert.equal(qbit.status, 201, JSON.stringify(qbit.body));

  const wrongSearch = await callJson(
    app,
    `/api/integrations/${qbit.body.instance.id}/search?term=x`,
  );
  assert.equal(wrongSearch.status, 400, JSON.stringify(wrongSearch.body));
  assert.match(String(wrongSearch.body.error.message), /has no library search/);
  assert.match(String(wrongSearch.body.error.message), /GET \/api\/qbit\//);

  const wrongRefresh = await postJson(
    app,
    `/api/integrations/${qbit.body.instance.id}/refresh`,
    {},
  );
  assert.equal(wrongRefresh.status, 400, JSON.stringify(wrongRefresh.body));
  assert.match(String(wrongRefresh.body.error.message), /has no library refresh/);

  const kindChange = await postJson(app, "/api/integrations", {
    id: qbit.body.instance.id,
    kind: "jellyfin",
  });
  assert.equal(kindChange.status, 400, JSON.stringify(kindChange.body));
  assert.match(String(kindChange.body.error.message), /kind cannot be changed/);

  const nothing = await postJson(app, "/api/integrations", { id: qbit.body.instance.id });
  assert.equal(nothing.status, 400, JSON.stringify(nothing.body));
  assert.match(String(nothing.body.error.message), /nothing to update/);

  const cleaned = await deleteJson(app, `/api/integrations/${qbit.body.instance.id}`);
  assert.equal(cleaned.status, 200, JSON.stringify(cleaned.body));
});

test("an Emby instance is stored, tested, refreshed and searched", async () => {
  const EMBY_KEY = "emby-e2e-key-0123456789";
  const emby = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const key = request.headers["x-emby-token"];
    if (key !== EMBY_KEY) {
      json(response, 401, { error: "refused" });
      return;
    }
    if (request.method === "GET" && url.pathname === "/System/Info") {
      json(response, 200, { ProductName: "Emby Server", Version: "4.9.0" });
      return;
    }
    if (request.method === "POST" && url.pathname === "/Library/Refresh") {
      response.writeHead(204);
      response.end();
      return;
    }
    if (request.method === "GET" && url.pathname === "/Items") {
      json(response, 200, { Items: [JELLYFIN_ITEM] });
      return;
    }
    json(response, 404, { error: "not found" });
  });
  await new Promise<void>((resolve) => emby.listen(0, "127.0.0.1", resolve));
  const embyUrl = `http://127.0.0.1:${(emby.address() as { port: number }).port}`;
  try {
    const created = await postJson(app, "/api/integrations", {
      kind: "emby",
      name: "Home Emby",
      baseUrl: embyUrl,
      apiKey: EMBY_KEY,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.instance.kind, "emby");
    assert.equal(created.body.instance.secretLabel, "api-key");
    const id = created.body.instance.id as string;

    const tested = await postJson(app, `/api/integrations/${id}/test`, {});
    assert.equal(tested.status, 200, JSON.stringify(tested.body));
    assert.equal(tested.body.ok, true);

    const refreshed = await postJson(app, `/api/integrations/${id}/refresh`, {});
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    assert.equal(refreshed.body.ok, true);

    const searched = await callJson(
      app,
      `/api/integrations/${id}/search?term=Arrival&limit=1`,
    );
    assert.equal(searched.status, 200, JSON.stringify(searched.body));
    assert.equal(searched.body.items.length, 1);

    const removed = await deleteJson(app, `/api/integrations/${id}`);
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
  } finally {
    await new Promise<void>((resolve) => emby.close(() => resolve()));
  }
});

test("a Plex instance is stored, tested, refreshed and searched", async () => {
  const PLEX_TOKEN = "plex-e2e-token-0123456789";
  const ITEM = {
    ratingKey: "plex-1",
    title: "Arrival",
    type: "movie",
    year: 2016,
    addedAt: 1_764_547_200,
    Guid: [{ id: "tmdb://329865" }],
    Media: [{ Part: [{ file: "/media/Arrival (2016)/Arrival.mkv" }] }],
  };
  const plex = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const token = request.headers["x-plex-token"];
    if (token !== PLEX_TOKEN) {
      json(response, 401, { error: "refused" });
      return;
    }
    if (request.method === "GET" && url.pathname === "/library/sections") {
      json(response, 200, {
        MediaContainer: {
          size: 1,
          Directory: [
            {
              key: "1",
              type: "movie",
              title: "Movies",
              Location: [{ path: "/media/movies" }],
            },
          ],
        },
      });
      return;
    }
    if (request.method === "GET" && url.pathname === "/library/sections/refresh") {
      json(response, 200, { MediaContainer: { size: 0 } });
      return;
    }
    if (request.method === "GET" && url.pathname === "/hubs/search") {
      json(response, 200, {
        MediaContainer: { Hub: [{ type: "movie", Metadata: [ITEM] }] },
      });
      return;
    }
    json(response, 404, { error: "not found" });
  });
  await new Promise<void>((resolve) => plex.listen(0, "127.0.0.1", resolve));
  const plexUrl = `http://127.0.0.1:${(plex.address() as { port: number }).port}`;
  try {
    const created = await postJson(app, "/api/integrations", {
      kind: "plex",
      name: "Home Plex",
      baseUrl: plexUrl,
      apiKey: PLEX_TOKEN,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.instance.kind, "plex");
    assert.equal(created.body.instance.secretLabel, "plex-token");
    assert.equal(JSON.stringify(created.body).includes(PLEX_TOKEN), false);
    const id = created.body.instance.id as string;

    const tested = await postJson(app, `/api/integrations/${id}/test`, {});
    assert.equal(tested.status, 200, JSON.stringify(tested.body));
    assert.equal(tested.body.ok, true);

    const refreshed = await postJson(app, `/api/integrations/${id}/refresh`, {});
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    assert.equal(refreshed.body.ok, true);

    const searched = await callJson(
      app,
      `/api/integrations/${id}/search?term=Arrival&limit=1`,
    );
    assert.equal(searched.status, 200, JSON.stringify(searched.body));
    assert.equal(searched.body.items.length, 1);
    assert.equal(searched.body.items[0].id, "plex-1");
    assert.deepEqual(searched.body.items[0].providerIds, { tmdb: "329865" });

    const removed = await deleteJson(app, `/api/integrations/${id}`);
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
  } finally {
    await new Promise<void>((resolve) => plex.close(() => resolve()));
  }
});
