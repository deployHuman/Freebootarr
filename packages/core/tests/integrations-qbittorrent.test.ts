import { test } from "node:test";
import assert from "node:assert/strict";

import {
  createQbittorrentClient,
  IntegrationError,
  QbittorrentIntegration,
  type QbittorrentInstance,
} from "../src/integrations/index.js";

const SECRET = "correct-horse-battery-staple";

const INSTANCE: QbittorrentInstance = {
  id: "instance-qbit-1",
  kind: "qbittorrent",
  baseUrl: "http://qb.example:8080",
  username: "admin",
  category: "freebootarr",
};

function hash(index: number): string {
  return index.toString(16).padStart(40, "0");
}

interface TorrentFixture {
  hash: string;
  name: string;
  state: string;
  progress: number;
  size?: number;
  num_seeds?: number;
  num_leechs?: number;
  category?: string;
  tags?: string;
}

/**
 * A qBittorrent-shaped fetch: the same endpoints the probe and the adapter
 * call, with a cookie session so a test proves the sign-in actually happened.
 */
class FakeQbittorrent {
  username = "admin";
  password = SECRET;

  version = "v5.0.0";
  apiVersion = "2.11.2";

  categories: Record<string, { name: string; savePath: string }> = {
    "": { name: "", savePath: "" },
    tv: { name: "tv", savePath: "/srv/tv" },
    freebootarr: { name: "freebootarr", savePath: "/srv/downloads" },
  };

  preferences: Record<string, unknown> = {
    save_path: "/srv/downloads",
    queueing_enabled: true,
    web_ui_port: 8080,
    web_ui_username: "admin",
    web_ui_password: "webui-secret",
    web_ui_api_key: "webui-api-secret",
    temp_path: "/srv/tmp",
  };

  torrents: TorrentFixture[] = [];

  loginHits = 0;
  versionHits = 0;
  infoHits = 0;
  createHits: URLSearchParams[] = [];
  setCategoryHits: URLSearchParams[] = [];

  /** Model an upstream that refuses the credentials at the login route. */
  loginStatus: number | null = null;
  /** Model a client whose API answer is 403 even after a fresh login. */
  apiForbidden = false;
  /** Model a base URL that points at the wrong path. */
  versionStatus: number | null = null;
  versionRetryAfter: string | null = null;
  createStatus: number | null = null;
  failWith: Error | null = null;

  private session: string | null = null;
  private sessionCount = 0;

  readonly fetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    if (this.failWith !== null) throw this.failWith;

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
    if (this.apiForbidden) return new Response("Forbidden", { status: 403 });

    switch (`${method} ${url.pathname}`) {
      case "GET /api/v2/app/version": {
        this.versionHits += 1;
        if (this.versionStatus !== null) {
          return new Response("", {
            status: this.versionStatus,
            ...(this.versionRetryAfter === null
              ? {}
              : { headers: { "retry-after": this.versionRetryAfter } }),
          });
        }
        return new Response(this.version, { status: 200 });
      }
      case "GET /api/v2/app/webapiVersion":
        return new Response(this.apiVersion, { status: 200 });
      case "GET /api/v2/torrents/categories":
        return json(this.categories);
      case "GET /api/v2/app/preferences":
        return json(this.preferences);
      case "POST /api/v2/torrents/createCategory": {
        const form = new URLSearchParams(body);
        this.createHits.push(form);
        if (this.createStatus !== null) {
          return new Response("", { status: this.createStatus });
        }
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
        const target = this.torrents.find((torrent) => torrent.hash === form.get("hashes"));
        if (target !== undefined) target.category = form.get("category") ?? "";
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

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function integration(fake: FakeQbittorrent): QbittorrentIntegration {
  return new QbittorrentIntegration(INSTANCE, SECRET, { fetch: fake.fetch });
}

test("the factory builds the adapter from the instance, the secret and the injected fetch", async () => {
  const fake = new FakeQbittorrent();
  const client = createQbittorrentClient(INSTANCE, SECRET, { fetch: fake.fetch });

  assert.equal(client.id, "instance-qbit-1");
  assert.equal(client.protocol, "torrent");
  await client.test();
  assert.equal(fake.loginHits, 1);
  assert.equal(fake.versionHits, 1);

  assert.throws(
    () =>
      createQbittorrentClient(
        { ...INSTANCE, kind: "jellyfin" },
        SECRET,
        { fetch: fake.fetch },
      ),
    (error: unknown) => IntegrationError.is(error) && error.kind === "invalid",
  );
  assert.throws(
    () => createQbittorrentClient(INSTANCE, "   ", { fetch: fake.fetch }),
    (error: unknown) => IntegrationError.is(error) && error.kind === "invalid",
  );
});

test("the probe copies only the four safe preference fields out", async () => {
  const fake = new FakeQbittorrent();
  const probe = await integration(fake).probe();

  assert.deepEqual(probe, {
    version: "v5.0.0",
    apiVersion: "2.11.2",
    categories: ["freebootarr", "tv"],
    defaultSavePath: "/srv/downloads",
    queueingEnabled: true,
  });

  const serialised = JSON.stringify(probe);
  assert.equal(serialised.includes("web_ui_password"), false);
  assert.equal(serialised.includes("webui-secret"), false);
  assert.equal(serialised.includes("webui-api-secret"), false);
  assert.equal(serialised.includes("/srv/tmp"), false);
  assert.equal(serialised.includes(SECRET), false);
});

test("ensuring a category present does not call createCategory", async () => {
  const fake = new FakeQbittorrent();
  const result = await integration(fake).ensureCategory("freebootarr");

  assert.deepEqual(result, {
    name: "freebootarr",
    created: false,
    path: "/srv/downloads",
  });
  assert.deepEqual(fake.createHits, []);
});

test("ensuring a category reuses an existing spelling case-insensitively", async () => {
  const fake = new FakeQbittorrent();
  fake.categories.Movies = { name: "Movies", savePath: "/srv/downloads/Movies" };
  const result = await integration(fake).ensureCategory("movies");

  assert.deepEqual(result, {
    name: "Movies",
    created: false,
    path: "/srv/downloads/Movies",
  });
  assert.deepEqual(fake.createHits, []);
});

test("ensuring an absent category creates it once with its media folder", async () => {
  const fake = new FakeQbittorrent();
  const subject = integration(fake);

  const first = await subject.ensureCategory("  movies  ");
  assert.deepEqual(first, { name: "movies", created: true, path: "/srv/downloads/movies" });
  assert.equal(fake.createHits.length, 1);
  assert.equal(fake.createHits[0]?.get("category"), "movies");
  assert.equal(fake.createHits[0]?.get("savePath"), "/srv/downloads/movies");

  const second = await subject.ensureCategory("movies");
  assert.deepEqual(second, { name: "movies", created: false, path: "/srv/downloads/movies" });
  assert.equal(fake.createHits.length, 1);
});

test("an explicit save path overrides the derived media folder", async () => {
  const fake = new FakeQbittorrent();
  const result = await integration(fake).ensureCategory("custom", "/srv/custom");

  assert.deepEqual(result, { name: "custom", created: true, path: "/srv/custom" });
  assert.equal(fake.createHits[0]?.get("savePath"), "/srv/custom");
});

test("a 409 from createCategory is the race, not a failure", async () => {
  const fake = new FakeQbittorrent();
  fake.createStatus = 409;

  const result = await integration(fake).ensureCategory("movies");
  assert.deepEqual(result, { name: "movies", created: false, path: null });
});

test("category details report each category's folder", async () => {
  const fake = new FakeQbittorrent();
  const details = await integration(fake).categoryDetails();

  assert.deepEqual(details, [
    { name: "freebootarr", path: "/srv/downloads" },
    { name: "tv", path: "/srv/tv" },
  ]);
});

test("the queue summary groups the adapter's canonical states", async () => {
  const fake = new FakeQbittorrent();
  fake.torrents = [
    { hash: hash(1), name: "Queued", state: "queuedDL", progress: 0 },
    {
      hash: hash(2),
      name: "Transferring",
      state: "downloading",
      progress: 0.4,
      size: 100,
      num_seeds: 3,
      num_leechs: 2,
      category: "movies",
      tags: "freebootarr, 4k, freebootarr-13a180aa-874d-44b9-a301-d944a48a8c27",
    },
    { hash: hash(3), name: "Uploading", state: "uploading", progress: 0.7 },
    { hash: hash(4), name: "Paused", state: "pausedDL", progress: 0.2 },
    { hash: hash(5), name: "Seeding", state: "stalledUP", progress: 1 },
    { hash: hash(6), name: "Broken", state: "error", progress: 0.1 },
  ];

  const summary = await integration(fake).queueSummary();

  assert.equal(summary.total, 6);
  assert.deepEqual(summary.byState, {
    queued: 1,
    downloading: 2,
    paused: 1,
    finished: 1,
    failed: 1,
  });
  assert.deepEqual(summary.items[1], {
    id: hash(2),
    name: "Transferring",
    state: "downloading",
    progress: 0.4,
    sizeBytes: 100,
    seeds: 3,
    peers: 2,
    category: "movies",
    tags: ["freebootarr", "4k"],
  });
  assert.equal(
    JSON.stringify(summary).includes("freebootarr-13a180aa"),
    false,
    "the internal correlation marker is not part of the queue",
  );
  assert.equal(summary.items[0]?.category, null, "the unnamed default category stays absent");
  assert.equal(fake.infoHits, 1);
  assert.equal(JSON.stringify(summary).includes(SECRET), false);
});

test("errors map onto the integration kinds: 401 and 403 are auth", async () => {
  const refusedLogin = new FakeQbittorrent();
  refusedLogin.loginStatus = 401;
  await assert.rejects(
    () => integration(refusedLogin).probe(),
    (error: unknown) => IntegrationError.is(error) && error.kind === "auth",
  );

  const refusedApi = new FakeQbittorrent();
  refusedApi.apiForbidden = true;
  await assert.rejects(
    () => integration(refusedApi).probe(),
    (error: unknown) => IntegrationError.is(error) && error.kind === "auth",
  );
});

test("errors map onto the integration kinds: network is unavailable and 404 is invalid", async () => {
  const offline = new FakeQbittorrent();
  offline.failWith = new TypeError("fetch failed: ECONNREFUSED");
  await assert.rejects(
    () => integration(offline).probe(),
    (error: unknown) =>
      IntegrationError.is(error) &&
      error.kind === "unavailable" &&
      error.message.includes("ECONNREFUSED"),
  );

  const wrongBaseUrl = new FakeQbittorrent();
  wrongBaseUrl.versionStatus = 404;
  await assert.rejects(
    () => integration(wrongBaseUrl).probe(),
    (error: unknown) =>
      IntegrationError.is(error) &&
      error.kind === "invalid" &&
      error.message.includes("check the base URL"),
  );
});

test("a 429 carries the server's retry evidence", async () => {
  const fake = new FakeQbittorrent();
  fake.versionStatus = 429;
  fake.versionRetryAfter = "7";

  await assert.rejects(
    () => integration(fake).probe(),
    (error: unknown) =>
      IntegrationError.is(error) &&
      error.kind === "rate-limited" &&
      error.retryAfterMs === 7_000,
  );
});

test("a queue failure from the adapter keeps the typed kind and never the secret", async () => {
  const offline = new FakeQbittorrent();
  offline.failWith = new TypeError("network down");

  await assert.rejects(
    () => integration(offline).queueSummary(),
    (error: unknown) =>
      IntegrationError.is(error) &&
      error.kind === "unavailable" &&
      !error.message.includes(SECRET),
  );
});

test("setTorrentCategory moves a held torrent and refuses one the client does not hold", async () => {
  const fake = new FakeQbittorrent();
  fake.torrents = [
    {
      hash: hash(7),
      name: "Ebenezer.2026.HC.1080p.WEB-DL.mkv",
      state: "uploading",
      progress: 1,
      category: "music",
    },
  ];

  const changed = await integration(fake).setTorrentCategory(hash(7), "movies");
  assert.equal(changed.name, "Ebenezer.2026.HC.1080p.WEB-DL.mkv");
  assert.equal(changed.previousCategory, "music");
  assert.equal(changed.category, "movies");
  assert.equal(fake.setCategoryHits[0]?.get("hashes"), hash(7));
  assert.equal(fake.categories["movies"]?.name, "movies", "a missing category is created first");

  await assert.rejects(
    integration(fake).setTorrentCategory(hash(9), "movies"),
    (error: unknown) => IntegrationError.is(error) && error.kind === "not-found",
  );
  await assert.rejects(
    integration(fake).setTorrentCategory(hash(7), "  "),
    (error: unknown) => IntegrationError.is(error) && error.kind === "invalid",
  );
});
