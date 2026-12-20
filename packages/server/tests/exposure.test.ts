/**
 * The exposure routes: parse, metadata and the comparator.
 *
 * These are mounted by `app.ts` in a later pass, so the test builds a server
 * from the handlers directly. That is deliberate: it pins the module contract
 * (handled-or-not, status codes, shapes) without depending on the parent, and it
 * is the only place that can assert the handler *declines* a path it does not
 * own — a route that quietly answers everything is how two routers start
 * fighting over one URL.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type {
  MetadataProvider,
  ProviderAlias,
  ProviderCandidate,
  ProviderEntity,
  ProviderSubject,
  SearchQuery,
  SubjectKind,
} from "@freebootarr/core";

type Server = typeof import("../src/http.js");

let helpers: Server;
let server: http.Server;
let base: string;

const calls: string[] = [];

const fakeProvider: MetadataProvider = {
  id: "musicbrainz",
  async search(kind: SubjectKind, query: SearchQuery): Promise<readonly ProviderCandidate[]> {
    calls.push(`search:${kind}:${query.title ?? ""}:${query.artist ?? ""}`);
    return [
      {
        provider: "musicbrainz",
        providerId: "c0ffee00-0000-4000-8000-000000000001",
        kind,
        title: query.title ?? "untitled",
        artist: query.artist ?? null,
        score: 100,
      } as unknown as ProviderCandidate,
    ];
  },
  async lookup(subject: ProviderSubject): Promise<ProviderEntity> {
    calls.push(`lookup:${subject.provider}:${subject.kind}:${subject.providerId}`);
    return {
      provider: "musicbrainz",
      providerId: subject.providerId,
      kind: subject.kind,
    } as unknown as ProviderEntity;
  },
  async aliases(_kind: SubjectKind, providerId: string): Promise<readonly ProviderAlias[]> {
    calls.push(`aliases:${providerId}`);
    return [];
  },
};

before(async () => {
  helpers = await import("../src/http.js");
  const { handleParse } = await import("../src/parse.js");
  const { handleMetadata } = await import("../src/metadata.js");
  const { handleDecide } = await import("../src/decide.js");

  const deps = { providers: new Map([["musicbrainz", fakeProvider]]) };

  server = http.createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const path = url.pathname;
      const method = request.method ?? "GET";
      try {
        if (await handleParse(request, response, url, path, method)) return;
        if (await handleMetadata(request, response, url, path, method, deps)) return;
        if (await handleDecide(request, response, url, path, method)) return;
        helpers.send(response, 404, { error: "not found" });
      } catch (error) {
        if (error instanceof helpers.HttpError) {
          helpers.send(response, error.status, { error: error.message, details: error.details });
          return;
        }
        helpers.send(response, 500, { error: "internal" });
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function get(path: string): Promise<{ status: number; body: any }> {
  const response = await fetch(`${base}${path}`);
  return { status: response.status, body: await response.json() };
}

test("a parsed name comes back with its evidence", async () => {
  const { status, body } = await get(
    "/api/parse?name=" + encodeURIComponent("The.Show.S02E03.1080p.WEB-DL.DDP5.1.H.264-GROUP"),
  );
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.release.title, "The Show");
  assert.deepEqual(body.release.seasons, [2]);
  assert.deepEqual(body.release.episodes, [3]);
});

test("a name with no title is refused as an answer, not as a bad request", async () => {
  const { status, body } = await get("/api/parse?name=" + encodeURIComponent("1080p"));
  assert.equal(status, 200);
  assert.equal(body.ok, false);
  assert.equal(typeof body.reason, "string");
});

test("a parse without a name is a 400, because the caller made a mistake", async () => {
  const { status } = await get("/api/parse");
  assert.equal(status, 400);
});

test("the provider list is honest when nothing is configured", async () => {
  const { handleMetadata } = await import("../src/metadata.js");
  const url = new URL("http://x/api/metadata");
  const captured: { status?: number; body?: unknown } = {};
  const response = {
    writeHead(status: number) {
      captured.status = status;
      return this;
    },
    end(body: string) {
      captured.body = JSON.parse(body);
    },
  } as unknown as import("node:http").ServerResponse;

  await handleMetadata(
    {} as import("node:http").IncomingMessage,
    response,
    url,
    url.pathname,
    "GET",
    {},
  );
  assert.deepEqual(captured.body, { providers: [] });
});

test("music search names the fields it means", async () => {
  calls.length = 0;
  const { status, body } = await get(
    "/api/metadata/musicbrainz/search?kind=release-group&artist=Bj%C3%B6rk&title=Homogenic",
  );
  assert.equal(status, 200);
  assert.equal(body.candidates.length, 1);
  assert.deepEqual(calls, ["search:release-group:Homogenic:Björk"]);
});

test("a music search with neither title nor artist is a 400", async () => {
  const { status } = await get("/api/metadata/musicbrainz/search?kind=artist");
  assert.equal(status, 400);
});

test("an unconfigured provider is a 503 that says so", async () => {
  const { handleMetadata } = await import("../src/metadata.js");
  const url = new URL("http://x/api/metadata/spotify/search?kind=artist&title=x");
  const captured: { status?: number } = {};
  const response = {
    writeHead(status: number) {
      captured.status = status;
      return this;
    },
    end() {},
  } as unknown as import("node:http").ServerResponse;
  await assert.rejects(
    () =>
      handleMetadata({} as import("node:http").IncomingMessage, response, url, url.pathname, "GET", {
        providers: new Map(),
      }),
    (error: unknown) => (error as { status?: number }).status === 503,
  );
});

test("a lookup passes the provider identity through unchanged", async () => {
  calls.length = 0;
  const { status } = await get(
    "/api/metadata/musicbrainz/entity?kind=release&id=c0ffee00-0000-4000-8000-000000000001",
  );
  assert.equal(status, 200);
  assert.deepEqual(calls, ["lookup:musicbrainz:release:c0ffee00-0000-4000-8000-000000000001"]);
});

test("the comparator is served from the comparator itself", async () => {
  const core = await import("@freebootarr/core");
  const { status, body } = await get("/api/decide/comparator");
  assert.equal(status, 200);
  assert.equal(body.steps.length, core.COMPARATOR_STEPS.length);
  assert.equal(body.steps[0].step, "quality");
  assert.deepEqual(
    body.steps.map((entry: { step: string }) => entry.step),
    [...core.COMPARATOR_STEPS],
  );
});

test("a handler declines a path it does not own", async () => {
  const { handleDecide } = await import("../src/decide.js");
  const url = new URL("http://x/api/something-else");
  const owned = await handleDecide(
    {} as import("node:http").IncomingMessage,
    {} as import("node:http").ServerResponse,
    url,
    url.pathname,
    "GET",
  );
  assert.equal(owned, false);
});
