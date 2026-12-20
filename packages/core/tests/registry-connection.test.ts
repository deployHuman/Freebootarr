/**
 * Test-connection at the registry boundary.
 *
 * Every transport here is an injected `fetch`. No socket is opened and no test
 * waits on real time; the two adapters are driven through the same fake the
 * server would inject.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type {
  ProviderInput,
  ProviderServiceOptions,
} from "../src/registry/index.js";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-registry-conn-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.FREEBOOTARR_PROVIDER_KEY;
delete process.env.OVERTURE_PROVIDER_KEY;

type Registry = typeof import("../src/registry/index.js");
type DbModule = typeof import("../src/db.js");
type Logs = typeof import("../src/logs/root.js");
type IndexerFetchLike = import("../src/indexers/torznab.js").IndexerFetchLike;

let registry: Registry;
let dbmod: DbModule;
let NOOP: Logs["NOOP_LOGGER"];

const API_KEY = "test-api-key-0123456789";

const CAPS = `<?xml version="1.0" encoding="UTF-8"?>
<caps>
  <server version="1.0" title="Fixture"/>
  <limits max="100" default="50"/>
  <searching>
    <search available="yes" supportedParams="q"/>
    <tv-search available="yes" supportedParams="q,season,ep"/>
    <movie-search available="yes" supportedParams="q,imdbid"/>
    <music-search available="no" supportedParams="q"/>
  </searching>
  <categories>
    <category id="2000" name="Movies"/>
    <category id="5000" name="TV"/>
  </categories>
</caps>`;

function clock(): string {
  return "2026-12-04T20:00:00.000Z";
}

function service(fetch?: IndexerFetchLike, options: Partial<ProviderServiceOptions> = {}) {
  return new registry.ProviderService({
    clock,
    actor: "test:registry",
    logger: NOOP,
    ...(fetch === undefined ? {} : { instantiate: { fetch, now: () => 0 } }),
    ...options,
  });
}

before(async () => {
  dbmod = await import("../src/db.js");
  const migrations = await import("../src/migrations.js");
  migrations.migrate();
  registry = await import("../src/registry/index.js");
  const logs = await import("../src/logs/root.js");
  NOOP = logs.NOOP_LOGGER;
});

after(() => {
  dbmod?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function createIndexer(id: string, overrides: Partial<ProviderInput> = {}) {
  return service().create({
    id,
    kind: "site",
    implementation: "torznab",
    name: "Fixture indexer",
    settings: { baseUrl: "https://idx.example/api" },
    secrets: { apiKey: API_KEY },
    ...overrides,
  });
}

function createQbt(id: string) {
  return service().create({
    id,
    kind: "download-client",
    implementation: "qbittorrent",
    name: "Fixture client",
    settings: { baseUrl: "http://client.example:8080", username: "admin" },
    secrets: { password: "fixture-password-0123456789" },
  });
}

test("an indexer reports the capabilities it declares, without echoing the key", async () => {
  createIndexer("idx-caps");
  const requests: string[] = [];
  const fetch: IndexerFetchLike = async (input) => {
    requests.push(String(input));
    return new Response(CAPS, { status: 200, headers: { "content-type": "application/xml" } });
  };

  const result = await service(fetch).test("idx-caps");

  assert.equal(result.ok, true);
  if (!result.ok || result.kind !== "indexer") {
    assert.fail(`expected an indexer result, got ${JSON.stringify(result)}`);
  }
  assert.equal(result.protocol, "torrent");
  assert.equal(result.privacy, "public");
  assert.equal(result.capabilities.modes.tv, true);
  assert.equal(result.capabilities.modes.music, false);
  assert.deepEqual(result.capabilities.limits, { max: 100, default: 50 });
  assert.deepEqual(result.capabilities.categories, [100, 200]);
  assert.equal(requests.length, 1);
  assert.match(requests[0] ?? "", /t=caps/);
  // The adapter puts the key in the query string; the result must not carry it.
  assert.match(requests[0] ?? "", /apikey=/);
  assert.equal(JSON.stringify(result).includes(API_KEY), false);
});

test("a second connection test asks the endpoint again rather than trusting a cache", async () => {
  createIndexer("idx-caps-twice");
  let hits = 0;
  const fetch: IndexerFetchLike = async () => {
    hits += 1;
    return new Response(CAPS, { status: 200 });
  };

  const instance = service(fetch);
  await instance.test("idx-caps-twice");
  await instance.test("idx-caps-twice");
  assert.equal(hits, 2);
});

test("an indexer failure is typed, and the key never reaches the message", async () => {
  createIndexer("idx-denied");
  const fetch: IndexerFetchLike = async () =>
    new Response("denied", { status: 401, headers: { "retry-after": "30" } });

  const result = await service(fetch).test("idx-denied");

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, "auth");
  assert.equal(result.retryAfterMs, 30_000);
  assert.equal(result.message.includes(API_KEY), false);
  assert.match(result.message, /401/);
});

test("a failure whose text contains the secret or a query string is scrubbed", () => {
  const message = `GET https://idx.example/api?apikey=${API_KEY}&t=caps failed (${API_KEY})`;
  const scrubbed = registry.redactProviderError(message, [API_KEY]);

  assert.equal(scrubbed.includes(API_KEY), false);
  assert.equal(scrubbed.includes("t=caps"), false);
  assert.equal(scrubbed.includes("apikey=test"), false);
  assert.match(scrubbed, /\[redacted\]/);

  // A passkey that is not in the stored secret list is still removed, because
  // a query string is never safe to echo.
  const other = registry.redactProviderError("GET https://x.example/dl?passkey=deadbeef", []);
  assert.equal(other.includes("deadbeef"), false);
});

test("a download client reports that an unknown hash is absent, and adds nothing", async () => {
  createQbt("qbt-conn");
  const calls: string[] = [];
  const fetch: IndexerFetchLike = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("/api/v2/auth/login")) {
      return new Response("Ok.", {
        status: 200,
        headers: { "set-cookie": "SID=fixture; path=/" },
      });
    }
    if (url.includes("/api/v2/app/version")) return new Response("v4.6.0", { status: 200 });
    if (url.includes("/api/v2/torrents/info")) return new Response("[]", { status: 200 });
    return new Response("not found", { status: 404 });
  };

  const result = await service(fetch).test("qbt-conn");

  assert.equal(result.ok, true);
  if (!result.ok || result.kind !== "download-client") {
    assert.fail(`expected a download-client result, got ${JSON.stringify(result)}`);
  }
  assert.equal(result.protocol, "torrent");
  assert.equal(result.probe.lookup, "absent");
  assert.equal(result.probe.hash, "0".repeat(40));
  assert.deepEqual(result.states, ["queued", "downloading", "paused", "finished", "failed"]);

  assert.equal(calls.some((url) => url.includes("/torrents/add")), false);
  assert.equal(calls.some((url) => url.includes("hashes=")), true);
  assert.equal(JSON.stringify(result).includes("fixture-password"), false);
});

test("a refused sign-in is an auth failure, not an exception", async () => {
  createQbt("qbt-refused");
  const fetch: IndexerFetchLike = async () => new Response("Fails.", { status: 401 });

  const result = await service(fetch).test("qbt-refused");

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, "auth");
  assert.equal(result.kind, "download-client");
});

test("a client that invents an item for the probe hash proves nothing and is refused", async () => {
  createQbt("qbt-ghost");
  const fetch: IndexerFetchLike = async (input) => {
    const url = String(input);
    if (url.includes("/api/v2/auth/login")) {
      return new Response("Ok.", {
        status: 200,
        headers: { "set-cookie": "SID=fixture; path=/" },
      });
    }
    if (url.includes("/api/v2/app/version")) return new Response("v4.6.0", { status: 200 });
    if (url.includes("/api/v2/torrents/info")) {
      return new Response(
        JSON.stringify([
          { hash: "0".repeat(40), name: "ghost", state: "downloading", progress: 0.5 },
        ]),
        { status: 200 },
      );
    }
    return new Response("not found", { status: 404 });
  };

  const result = await service(fetch).test("qbt-ghost");

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, "invalid-response");
  assert.match(result.message, /absence must be null/);
});

test("an unavailable implementation reports its reason without touching the network", async () => {
  service().create({
    id: "idx-no-definition",
    kind: "site",
    implementation: "1337x",
    name: "1337x",
    settings: { baseUrl: "https://1337x.example/api" },
  });

  const fetch: IndexerFetchLike = async () => {
    throw new Error("the connection test must not reach the transport");
  };

  const result = await service(fetch).test("idx-no-definition");

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, "unavailable-implementation");
  assert.match(result.message, /definition/);
});

test("an unknown provider is a typed result, not a thrown 404", async () => {
  const result = await service().test("does-not-exist");

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, "not-found");
  assert.equal(result.kind, null);
});

test("an unreadable secret is reported by name and never becomes an empty string", async () => {
  createIndexer("idx-lost-key");

  const other = service(undefined, { key: Buffer.alloc(32, 11) });
  const result = await other.test("idx-lost-key");

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, "secret-unreadable");
  assert.match(result.message, /re-enter/i);
});
