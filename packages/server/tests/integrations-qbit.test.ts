import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";

import { HttpError } from "../src/http.js";

const stateDir = fs.mkdtempSync(path.join(process.cwd(), ".integrations-qbit-routes-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.JELLYFIN_URL;
delete process.env.JELLYFIN_API_KEY;

type IntegrationsModule = typeof import("../src/integrations.js");
type QbitModule = typeof import("../src/qbit.js");

let handleIntegrations: IntegrationsModule["handleIntegrations"];
let testIntegrationInstance: IntegrationsModule["testIntegrationInstance"];
let handleQbit: QbitModule["handleQbit"];

before(async () => {
  const core = await import("@freebootarr/core");
  core.migrate();
  const integrations = await import("../src/integrations.js");
  const qbit = await import("../src/qbit.js");
  handleIntegrations = integrations.handleIntegrations;
  testIntegrationInstance = integrations.testIntegrationInstance;
  handleQbit = qbit.handleQbit;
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

type AnyHandler = (
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
) => Promise<boolean>;

async function call(
  handler: AnyHandler,
  method: string,
  route: string,
  body?: unknown,
): Promise<{ status: number; data: any }> {
  const url = new URL(route, "http://localhost");
  const request = requestFor(method, route, body);
  const response = new FakeResponse();

  try {
    const handled = await handler(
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

async function withFetch<T>(impl: typeof fetch, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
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

function torrentHash(index: number): string {
  return index.toString(16).padStart(40, "0");
}

/**
 * A qBittorrent-shaped upstream with a cookie session. It answers both the
 * probe endpoints and the adapter's torrent listing, so one fake proves every
 * route path.
 */
class FakeQbittorrent {
  username = "admin";
  password = "qb-password";
  version = "v5.0.0";
  apiVersion = "2.11.2";

  categories: Record<string, { name: string; savePath: string }> = {
    freebootarr: { name: "freebootarr", savePath: "/srv/downloads" },
    tv: { name: "tv", savePath: "/srv/tv" },
  };

  readonly preferences = {
    save_path: "/srv/downloads",
    queueing_enabled: true,
    web_ui_password: "webui-secret",
    temp_path: "/srv/tmp",
  };

  torrents: unknown[] = [];
  loginHits = 0;
  infoHits = 0;
  createHits: URLSearchParams[] = [];
  setCategoryHits: URLSearchParams[] = [];
  loginStatus: number | null = null;

  private session: string | null = null;
  private sessionCount = 0;

  seedQueue(count: number): void {
    this.torrents = Array.from({ length: count }, (_, index) => ({
      hash: torrentHash(index + 1),
      name: `Torrent ${index + 1}`,
      state: "downloading",
      progress: 0.5,
      size: 1_000,
      num_seeds: 3,
      num_leechs: 1,
      category: "freebootarr",
      tags: "freebootarr, 4k",
    }));
  }

  readonly fetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
    );
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? init.body : "";

    if (url.pathname === "/api/v2/auth/login") {
      this.loginHits += 1;
      if (this.loginStatus !== null) {
        return new Response("", { status: this.loginStatus });
      }
      const form = new URLSearchParams(body);
      if (form.get("username") !== this.username || form.get("password") !== this.password) {
        return new Response("Fails.", { status: 200 });
      }
      this.session = `sid-${++this.sessionCount}`;
      return new Response("Ok.", {
        status: 200,
        headers: { "set-cookie": `SID=${this.session}; path=/; HttpOnly` },
      });
    }

    if (this.session === null || headers.get("cookie") !== `SID=${this.session}`) {
      return new Response("Forbidden", { status: 403 });
    }

    switch (`${method} ${url.pathname}`) {
      case "GET /api/v2/app/version":
        return new Response(this.version, { status: 200 });
      case "GET /api/v2/app/webapiVersion":
        return new Response(this.apiVersion, { status: 200 });
      case "GET /api/v2/torrents/categories":
        return json(this.categories);
      case "GET /api/v2/app/preferences":
        return json(this.preferences);
      case "POST /api/v2/torrents/createCategory": {
        const form = new URLSearchParams(body);
        this.createHits.push(form);
        const name = form.get("category") ?? "";
        this.categories[name] = { name, savePath: form.get("savePath") ?? "" };
        return new Response("", { status: 200 });
      }
      case "POST /api/v2/torrents/editCategory": {
        const form = new URLSearchParams(body);
        this.createHits.push(form);
        const name = form.get("category") ?? "";
        if (name.length > 0) this.categories[name] = { name, savePath: form.get("savePath") ?? "" };
        return new Response("", { status: 200 });
      }
      case "POST /api/v2/torrents/setCategory": {
        const form = new URLSearchParams(body);
        this.setCategoryHits.push(form);
        const hash = form.get("hashes") ?? "";
        for (const torrent of this.torrents as { hash: string; category?: string }[]) {
          if (torrent.hash === hash) torrent.category = form.get("category") ?? "";
        }
        return new Response("", { status: 200 });
      }
      case "GET /api/v2/torrents/info":
        this.infoHits += 1;
        return json(this.torrents);
      default:
        return new Response("Not Found", { status: 404 });
    }
  };
}

function jellyfinFetch(): typeof fetch {
  return async (input: string | URL | Request) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
    );
    if (url.pathname === "/System/Info") {
      return json({ ServerName: "jellyfin", Version: "10.10.0" });
    }
    return new Response("Not Found", { status: 404 });
  };
}

const integrationsCall = (
  method: string,
  route: string,
  body?: unknown,
): Promise<{ status: number; data: any }> => call(handleIntegrations, method, route, body);

const qbitCall = (
  method: string,
  route: string,
  body?: unknown,
): Promise<{ status: number; data: any }> => call(handleQbit, method, route, body);

async function addQbittorrent(name = "qBittorrent"): Promise<any> {
  const response = await integrationsCall("POST", "/api/integrations", {
    kind: "qbittorrent",
    name,
    baseUrl: "http://qb.example:8080",
    apiKey: "qb-password",
    username: "admin",
    category: "freebootarr",
  });
  assert.equal(response.status, 201);
  return response.data.instance;
}

async function addJellyfin(name = "Jellyfin"): Promise<any> {
  const response = await integrationsCall("POST", "/api/integrations", {
    kind: "jellyfin",
    name,
    baseUrl: "http://jelly.example:8096",
    apiKey: "jelly-secret",
  });
  assert.equal(response.status, 201);
  return response.data.instance;
}

test("the connection test dispatches on the instance kind", async () => {
  const jellyfin = await addJellyfin();
  const qbittorrent = await addQbittorrent();
  const fake = new FakeQbittorrent();

  const jellyfinTest = await withFetch(jellyfinFetch(), () =>
    integrationsCall("POST", `/api/integrations/${jellyfin.id}/test`),
  );
  assert.equal(jellyfinTest.status, 200);
  assert.equal(jellyfinTest.data.ok, true);
  assert.equal(jellyfinTest.data.kind, "jellyfin");

  const qbitTest = await withFetch(fake.fetch, () =>
    integrationsCall("POST", `/api/integrations/${qbittorrent.id}/test`),
  );
  assert.equal(qbitTest.status, 200);
  assert.deepEqual(qbitTest.data, {
    ok: true,
    kind: "qbittorrent",
    version: "v5.0.0",
    apiVersion: "2.11.2",
    categoryCount: 2,
  });
  assert.equal(JSON.stringify(qbitTest.data).includes("qb-password"), false);

  await integrationsCall("DELETE", `/api/integrations/${jellyfin.id}`);
  await integrationsCall("DELETE", `/api/integrations/${qbittorrent.id}`);
});

test("the dispatcher refuses a known kind with no adapter", async () => {
  const fabricated = {
    id: "unknown-1",
    kind: "kodi",
    name: "Kodi",
    baseUrl: "http://kodi.example:8080",
    enabled: true,
    createdAt: "2026-12-04T12:00:00.000Z",
    createdBy: "test",
    hasApiKey: true,
    source: "stored",
    secretLabel: "api-key",
  };

  await assert.rejects(
    () => testIntegrationInstance(fabricated as never, "some-secret"),
    (error: unknown) =>
      error instanceof HttpError &&
      error.status === 400 &&
      /this build has no adapter for it/.test(error.message),
  );
});

test("refresh and search on a qBittorrent instance name the correct endpoint", async () => {
  const qbittorrent = await addQbittorrent("No Jellyfin here");
  const unexpected = (() => {
    throw new Error("no upstream request should be made");
  }) as unknown as typeof fetch;

  const refreshed = await withFetch(unexpected, () =>
    integrationsCall("POST", `/api/integrations/${qbittorrent.id}/refresh`),
  );
  assert.equal(refreshed.status, 400);
  assert.match(refreshed.data.error.message, /has no library refresh/);
  assert.match(refreshed.data.error.message, /\/api\/qbit\/.+\/probe/);

  const searched = await withFetch(unexpected, () =>
    integrationsCall("GET", `/api/integrations/${qbittorrent.id}/search?term=quiet`),
  );
  assert.equal(searched.status, 400);
  assert.match(searched.data.error.message, /has no library search/);
  assert.match(searched.data.error.message, /\/api\/qbit\/.+\/categories/);

  await integrationsCall("DELETE", `/api/integrations/${qbittorrent.id}`);
});

test("the probe, categories, create and ensure routes answer from the client", async () => {
  const qbittorrent = await addQbittorrent();
  const fake = new FakeQbittorrent();

  const collected: unknown[] = [];

  await withFetch(fake.fetch, async () => {
    const probe = await qbitCall("GET", `/api/qbit/${qbittorrent.id}/probe`);
    assert.equal(probe.status, 200);
    assert.deepEqual(probe.data, {
      ok: true,
      kind: "qbittorrent",
      version: "v5.0.0",
      apiVersion: "2.11.2",
      categories: ["freebootarr", "tv"],
      defaultSavePath: "/srv/downloads",
      queueingEnabled: true,
    });
    collected.push(probe.data);

    const listed = await qbitCall("GET", `/api/qbit/${qbittorrent.id}/categories`);
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.data, {
      categories: ["freebootarr", "tv"],
      details: [
        { name: "freebootarr", path: "/srv/downloads" },
        { name: "tv", path: "/srv/tv" },
      ],
    });
    collected.push(listed.data);

    const created = await qbitCall("POST", `/api/qbit/${qbittorrent.id}/categories`, {
      name: "movies",
    });
    assert.equal(created.status, 200);
    assert.deepEqual(created.data, {
      ok: true,
      name: "movies",
      created: true,
      path: "/srv/downloads/movies",
    });
    collected.push(created.data);

    const repeated = await qbitCall("POST", `/api/qbit/${qbittorrent.id}/categories`, {
      name: "movies",
    });
    assert.equal(repeated.data.created, false);

    const after = await qbitCall("GET", `/api/qbit/${qbittorrent.id}/categories`);
    assert.deepEqual(after.data, {
      categories: ["freebootarr", "movies", "tv"],
      details: [
        { name: "freebootarr", path: "/srv/downloads" },
        { name: "movies", path: "/srv/downloads/movies" },
        { name: "tv", path: "/srv/tv" },
      ],
    });

    const ensured = await qbitCall("POST", `/api/qbit/${qbittorrent.id}/category/ensure`, {
      name: "tv",
    });
    assert.deepEqual(ensured.data, {
      ok: true,
      name: "tv",
      created: false,
      path: "/srv/tv",
    });

    const ensuredNew = await qbitCall("POST", `/api/qbit/${qbittorrent.id}/category/ensure`, {
      name: "anime",
    });
    assert.deepEqual(ensuredNew.data, {
      ok: true,
      name: "anime",
      created: true,
      path: "/srv/downloads/anime",
    });
  });

  const serialised = JSON.stringify(collected);
  assert.equal(serialised.includes("qb-password"), false);
  assert.equal(serialised.includes("webui-secret"), false);

  assert.equal(fake.createHits.length, 2);
  assert.equal(fake.createHits[0]?.get("category"), "movies");
  assert.equal(fake.createHits[0]?.get("savePath"), "/srv/downloads/movies");
  assert.equal(fake.createHits[1]?.get("category"), "anime");
  assert.equal(fake.createHits[1]?.get("savePath"), "/srv/downloads/anime");

  const missingName = await withFetch(fake.fetch, () =>
    qbitCall("POST", `/api/qbit/${qbittorrent.id}/categories`, {}),
  );
  assert.equal(missingName.status, 400);

  await integrationsCall("DELETE", `/api/integrations/${qbittorrent.id}`);
});

test("a non-qBittorrent id is rejected and an unknown id is absent", async () => {
  const jellyfin = await addJellyfin();

  const wrongKind = await qbitCall("GET", `/api/qbit/${jellyfin.id}/probe`);
  assert.equal(wrongKind.status, 400);
  assert.match(wrongKind.data.error.message, /this route needs qbittorrent/);

  const missing = await qbitCall("GET", "/api/qbit/does-not-exist/probe");
  assert.equal(missing.status, 404);

  const wrongMethod = await qbitCall("POST", `/api/qbit/${jellyfin.id}/probe`);
  assert.equal(wrongMethod.status, 405);

  await integrationsCall("DELETE", `/api/integrations/${jellyfin.id}`);
});

test("the queue is bounded by the default and by the caller's limit", async () => {
  const qbittorrent = await addQbittorrent();
  const fake = new FakeQbittorrent();
  fake.seedQueue(60);

  await withFetch(fake.fetch, async () => {
    const defaulted = await qbitCall("GET", `/api/qbit/${qbittorrent.id}/queue`);
    assert.equal(defaulted.status, 200);
    assert.equal(defaulted.data.total, 60);
    assert.equal(defaulted.data.items.length, 50);
    assert.equal(defaulted.data.byState.downloading, 60);
    assert.deepEqual(defaulted.data.items[0], {
      id: torrentHash(1),
      name: "Torrent 1",
      state: "downloading",
      progress: 0.5,
      sizeBytes: 1_000,
      seeds: 3,
      peers: 1,
      category: "freebootarr",
      tags: ["freebootarr", "4k"],
    });

    const limited = await qbitCall("GET", `/api/qbit/${qbittorrent.id}/queue?limit=2`);
    assert.equal(limited.status, 200);
    assert.equal(limited.data.total, 60);
    assert.equal(limited.data.items.length, 2);
  });

  assert.equal((await qbitCall("GET", `/api/qbit/${qbittorrent.id}/queue?limit=0`)).status, 400);
  assert.equal((await qbitCall("GET", `/api/qbit/${qbittorrent.id}/queue?limit=501`)).status, 400);
  assert.equal((await qbitCall("GET", `/api/qbit/${qbittorrent.id}/queue?limit=abc`)).status, 400);

  await integrationsCall("DELETE", `/api/integrations/${qbittorrent.id}`);
});

test("the queue filters by search text, state and category", async () => {
  const qbittorrent = await addQbittorrent();
  const fake = new FakeQbittorrent();
  fake.seedQueue(60);

  await withFetch(fake.fetch, async () => {
    const byName = await qbitCall("GET", `/api/qbit/${qbittorrent.id}/queue?q=torrent.20`);
    assert.equal(byName.status, 200);
    assert.equal(byName.data.total, 60);
    assert.equal(byName.data.matched, 1, "dots in the search match the dotted torrent name");
    assert.equal(byName.data.items.length, 1);
    assert.equal(byName.data.items[0].name, "Torrent 20");

    const byHash = await qbitCall("GET", `/api/qbit/${qbittorrent.id}/queue?q=${torrentHash(7)}`);
    assert.equal(byHash.status, 200);
    assert.equal(byHash.data.matched, 1);
    assert.equal(byHash.data.items[0].name, "Torrent 7");

    const byTag = await qbitCall("GET", `/api/qbit/${qbittorrent.id}/queue?q=4k&limit=3`);
    assert.equal(byTag.status, 200);
    assert.equal(byTag.data.matched, 60);
    assert.equal(byTag.data.items.length, 3);

    const byCategory = await qbitCall("GET", `/api/qbit/${qbittorrent.id}/queue?category=FREEBOOTARR`);
    assert.equal(byCategory.status, 200);
    assert.equal(byCategory.data.matched, 60);

    const byState = await qbitCall("GET", `/api/qbit/${qbittorrent.id}/queue?state=finished`);
    assert.equal(byState.status, 200);
    assert.equal(byState.data.matched, 0);
    assert.deepEqual(byState.data.items, []);

    const unknownState = await qbitCall("GET", `/api/qbit/${qbittorrent.id}/queue?state=bogus`);
    assert.equal(unknownState.status, 400);
  });

  await integrationsCall("DELETE", `/api/integrations/${qbittorrent.id}`);
});

test("a torrent is moved to another category through the qBittorrent route", async () => {
  const qbittorrent = await addQbittorrent();
  const fake = new FakeQbittorrent();
  fake.seedQueue(2);
  const target = torrentHash(1);

  await withFetch(fake.fetch, async () => {
    const changed = await qbitCall("POST", `/api/qbit/${qbittorrent.id}/torrents/${target}/category`, {
      category: "movies",
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.data));
    assert.deepEqual(changed.data, {
      ok: true,
      hash: target,
      name: "Torrent 1",
      previousCategory: "freebootarr",
      category: "movies",
    });
    assert.equal(fake.categories["movies"]?.name, "movies", "the missing category was created");
    assert.equal(fake.setCategoryHits[0]?.get("hashes"), target);

    const missing = await qbitCall("POST", `/api/qbit/${qbittorrent.id}/torrents/${torrentHash(9)}/category`, {
      category: "movies",
    });
    assert.equal(missing.status, 404);
    assert.match(String(missing.data.error.message), /not in this client/);

    const noCategory = await qbitCall("POST", `/api/qbit/${qbittorrent.id}/torrents/${target}/category`, {
      category: "   ",
    });
    assert.equal(noCategory.status, 400);

    const wrongMethod = await qbitCall("GET", `/api/qbit/${qbittorrent.id}/torrents/${target}/category`);
    assert.equal(wrongMethod.status, 405);
  });

  await integrationsCall("DELETE", `/api/integrations/${qbittorrent.id}`);
});

test("a refused sign-in is a typed auth failure on both surfaces", async () => {
  const qbittorrent = await addQbittorrent("Refused");
  const fake = new FakeQbittorrent();
  fake.loginStatus = 401;

  const tested = await withFetch(fake.fetch, () =>
    integrationsCall("POST", `/api/integrations/${qbittorrent.id}/test`),
  );
  assert.equal(tested.status, 200);
  assert.equal(tested.data.ok, false);
  assert.equal(tested.data.kind, "qbittorrent");
  assert.equal(tested.data.error.kind, "auth");
  assert.equal(JSON.stringify(tested.data).includes("qb-password"), false);

  const probed = await withFetch(fake.fetch, () =>
    qbitCall("GET", `/api/qbit/${qbittorrent.id}/probe`),
  );
  assert.equal(probed.status, 401);
  assert.equal(probed.data.error.details.kind, "auth");

  await integrationsCall("DELETE", `/api/integrations/${qbittorrent.id}`);
});
