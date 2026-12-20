import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";

import { HttpError } from "../src/http.js";

const stateDir = fs.mkdtempSync(path.join(process.cwd(), ".integrations-routes-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.JELLYFIN_URL;
delete process.env.JELLYFIN_API_KEY;

type Handler = typeof import("../src/integrations.js").handleIntegrations;

let handle: Handler;

before(async () => {
  const core = await import("@freebootarr/core");
  core.migrate();
  handle = (await import("../src/integrations.js")).handleIntegrations;
});

after(() => {
  fs.rmSync(stateDir, { recursive: true, force: true });
});

class FakeResponse {
  statusCode = 0;
  headers: Record<string, string> = {};
  payload = "";

  writeHead(status: number, headers: Record<string, string>): this {
    this.statusCode = status;
    this.headers = { ...headers };
    return this;
  }

  setHeader(name: string, value: string): this {
    this.headers[name] = value;
    return this;
  }

  end(chunk?: string | Buffer): this {
    this.payload = chunk === undefined ? "" : String(chunk);
    return this;
  }
}

function requestFor(method: string, route: string, body?: unknown): IncomingMessage {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
  const request = Readable.from(chunks);
  Object.assign(request, { method, url: route });
  return request as unknown as IncomingMessage;
}

async function call(
  method: string,
  route: string,
  body?: unknown,
): Promise<{ status: number; data: any }> {
  const url = new URL(route, "http://localhost");
  const request = requestFor(method, route, body);
  const response = new FakeResponse();

  try {
    const handled = await handle(
      request,
      response as unknown as ServerResponse,
      url,
      url.pathname,
      method,
    );
    assert.equal(handled, true, `${method} ${route} should be handled`);
  } catch (error) {
    if (error instanceof HttpError) {
      return {
        status: error.status,
        data: {
          error: {
            message: error.message,
            ...(error.details === undefined ? {} : { details: error.details }),
          },
        },
      };
    }
    throw error;
  }

  return {
    status: response.statusCode,
    data: response.payload === "" ? null : JSON.parse(response.payload),
  };
}

async function withFetch<T>(
  responder: (url: string, init: RequestInit) => Response | Promise<Response>,
  run: () => Promise<T>,
): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return responder(url, init ?? {});
  });
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function addJellyfin(name = "Test Jellyfin"): Promise<any> {
  const response = await call("POST", "/api/integrations", {
    kind: "jellyfin",
    name,
    baseUrl: "http://jelly.example:8096/",
    apiKey: "secret-route-key",
  });
  assert.equal(response.status, 201);
  return response.data.instance;
}

test("the list starts empty and never exposes a key", async () => {
  const empty = await call("GET", "/api/integrations");
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.data.instances, []);
  assert.equal(empty.data.envFallback, false);

  const instance = await addJellyfin();
  assert.match(instance.id, /^[0-9a-f-]{36}$/i);
  assert.equal(instance.hasApiKey, true);
  assert.equal(instance.source, "stored");
  assert.equal(instance.secretLabel, "api-key");
  assert.equal(JSON.stringify(instance).includes("secret-route-key"), false);

  const listed = await call("GET", "/api/integrations");
  assert.equal(listed.data.instances.length, 1);
  assert.equal(JSON.stringify(listed.data).includes("secret-route-key"), false);
  assert.equal(listed.data.instances[0].hasApiKey, true);

  const removed = await call("DELETE", `/api/integrations/${instance.id}`);
  assert.equal(removed.status, 200);
  assert.equal(removed.data.removed, true);
  assert.equal((await call("GET", "/api/integrations")).data.instances.length, 0);
});

test("an update can change metadata, keep the key, toggle enabled and refuse a kind change", async () => {
  const instance = await addJellyfin("Rename me");

  const updated = await call("POST", "/api/integrations", {
    id: instance.id,
    name: "Renamed",
    baseUrl: "https://jelly.example/",
    enabled: false,
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.instance.name, "Renamed");
  assert.equal(updated.data.instance.baseUrl, "https://jelly.example");
  assert.equal(updated.data.instance.enabled, false);
  assert.equal(updated.data.instance.hasApiKey, true);

  const kindChange = await call("POST", "/api/integrations", {
    id: instance.id,
    kind: "qbittorrent",
  });
  assert.equal(kindChange.status, 400);
  assert.match(kindChange.data.error.message, /kind cannot be changed/);

  const empty = await call("POST", "/api/integrations", { id: instance.id });
  assert.equal(empty.status, 400);

  await call("DELETE", `/api/integrations/${instance.id}`);
});

test("a connection test reports success and typed failure as results", async () => {
  const instance = await addJellyfin("Probe");

  const ok = await withFetch(
    () => json({ ServerName: "jellyfin", Version: "10.10.0" }),
    () => call("POST", `/api/integrations/${instance.id}/test`),
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.data.ok, true);
  assert.equal(ok.data.kind, "jellyfin");
  assert.equal(JSON.stringify(ok.data).includes("secret-route-key"), false);

  const refused = await withFetch(
    () => new Response(null, { status: 401 }),
    () => call("POST", `/api/integrations/${instance.id}/test`),
  );
  assert.equal(refused.status, 200);
  assert.equal(refused.data.ok, false);
  assert.equal(refused.data.error.kind, "auth");

  const redirected = await withFetch(
    () =>
      new Response(null, { status: 302, headers: { location: "http://elsewhere.example/" } }),
    () => call("POST", `/api/integrations/${instance.id}/test`),
  );
  assert.equal(redirected.data.ok, false);
  assert.equal(redirected.data.error.kind, "invalid");

  await call("DELETE", `/api/integrations/${instance.id}`);
});

test("search returns normalised items and validates its query", async () => {
  const instance = await addJellyfin("Search");

  const payload = {
    Items: [
      {
        Id: "item-1",
        Name: "The Quiet Signal",
        Type: "Movie",
        ProductionYear: 2021,
        ProviderIds: { Tmdb: "81234" },
        Path: "/media/movies/The Quiet Signal.mkv",
      },
    ],
  };

  const found = await withFetch(
    () => json(payload),
    () => call("GET", `/api/integrations/${instance.id}/search?term=quiet&limit=5`),
  );
  assert.equal(found.status, 200);
  assert.deepEqual(found.data.items, [
    {
      id: "item-1",
      name: "The Quiet Signal",
      type: "movie",
      productionYear: 2021,
      providerIds: { tmdb: "81234" },
      path: "/media/movies/The Quiet Signal.mkv",
    },
  ]);

  assert.equal((await call("GET", `/api/integrations/${instance.id}/search`)).status, 400);
  assert.equal(
    (await call("GET", `/api/integrations/${instance.id}/search?term=quiet&limit=0`)).status,
    400,
  );

  await call("DELETE", `/api/integrations/${instance.id}`);
});

test("refresh posts once to Jellyfin and reports upstream failure by kind", async () => {
  const instance = await addJellyfin("Refresh");
  const calls: { url: string; init: RequestInit }[] = [];

  const ok = await withFetch(
    (url, init) => {
      calls.push({ url, init });
      return new Response(null, { status: 204 });
    },
    () => call("POST", `/api/integrations/${instance.id}/refresh`),
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.data.ok, true);
  assert.equal(calls.length, 1);
  const [refresh] = calls;
  assert.ok(refresh !== undefined, "the refresh made one call");
  assert.equal(refresh.init.method, "POST");
  assert.equal(new URL(refresh.url).pathname, "/Library/Refresh");

  const limited = await withFetch(
    () => new Response(null, { status: 429, headers: { "retry-after": "9" } }),
    () => call("POST", `/api/integrations/${instance.id}/refresh`),
  );
  assert.equal(limited.status, 429);
  assert.equal(limited.data.error.details.kind, "rate-limited");
  assert.equal(limited.data.error.details.retryAfterMs, 9_000);

  await call("DELETE", `/api/integrations/${instance.id}`);
});

test("qBittorrent configuration is accepted, labelled and refused on Jellyfin-only routes", async () => {
  const created = await call("POST", "/api/integrations", {
    kind: "qbittorrent",
    name: "qBittorrent",
    baseUrl: "http://qb.example:8080",
    apiKey: "qb-secret",
    username: "admin",
    category: "freebootarr",
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.instance.kind, "qbittorrent");
  assert.equal(created.data.instance.secretLabel, "password");
  assert.equal(created.data.instance.username, "admin");
  assert.equal(created.data.instance.category, "freebootarr");
  assert.equal(JSON.stringify(created.data).includes("qb-secret"), false);

  const refreshed = await call("POST", `/api/integrations/${created.data.instance.id}/refresh`);
  assert.equal(refreshed.status, 400);
  assert.match(refreshed.data.error.message, /\/api\/qbit\/.+\/probe/);

  const searched = await call(
    "GET",
    `/api/integrations/${created.data.instance.id}/search?term=quiet`,
  );
  assert.equal(searched.status, 400);
  assert.match(searched.data.error.message, /\/api\/qbit\/.+\/categories/);

  await call("DELETE", `/api/integrations/${created.data.instance.id}`);
});

test("unknown instances and malformed bodies are refused", async () => {
  assert.equal((await call("POST", "/api/integrations/missing/test")).status, 404);
  assert.equal((await call("DELETE", "/api/integrations/missing")).status, 404);
  assert.equal((await call("POST", "/api/integrations", [])).status, 400);
  assert.equal(
    (
      await call("POST", "/api/integrations", {
        kind: "kodi",
        name: "Nope",
        baseUrl: "http://nope.example",
        apiKey: "key",
      })
    ).status,
    400,
  );
});
