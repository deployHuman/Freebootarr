/**
 * `work` over HTTP, against the real MusicBrainz adapter and a fake upstream.
 *
 * `work` is a first-class MusicBrainz entity and a declared subject kind in
 * core, but the route kept its own copy of the kind list and left `work` out,
 * so no client could name it. This spec proves the wiring rather than the
 * adapter's shape: the real `MusicBrainzProvider` is injected through
 * `AppOptions.metadata`, pointed at a local `node:http` stub, and the route is
 * driven the way the dashboard and the CLI drive it.
 *
 * The stub answers the exact paths the adapter builds — `/ws/2/work` for a
 * search and `/ws/2/work/:id` for a lookup and an alias read — so a forwards-to
 * -the-wrong-kind regression fails here. A kind outside core's vocabulary is
 * still refused by the route before the provider is asked.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import { callJson, startE2eApp, type E2eApp } from "./e2e-support.js";

const WORK_ID = "work-e2e-1";
const WORK_TITLE = "Symphony No. 9 in D minor";
const USER_AGENT = "Freebootarr/0.0 ( https://example.invalid/contact )";

/** The message the route produced before `work` was added, plus `work` itself. */
const REFUSAL = "kind must be one of artist, release-group, release, recording, work, movie, series";

interface SeenRequest {
  readonly method: string;
  readonly pathname: string;
  readonly query: URLSearchParams;
}

const seen: SeenRequest[] = [];

function json(response: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
  });
  response.end(payload);
}

const WORK_SEARCH = {
  works: [
    {
      id: WORK_ID,
      title: WORK_TITLE,
      type: "Symphony",
      language: "zxx",
      score: 100,
    },
  ],
};

const WORK_ENTITY = {
  id: WORK_ID,
  title: WORK_TITLE,
  type: "Symphony",
  language: "zxx",
  aliases: [
    {
      name: "Ninth Symphony",
      "sort-name": "Ninth Symphony",
      locale: "en",
      type: "Work name",
      primary: true,
    },
  ],
};

function listener(request: http.IncomingMessage, response: http.ServerResponse): void {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  seen.push({
    method: request.method ?? "",
    pathname: url.pathname,
    query: new URLSearchParams(url.searchParams),
  });

  if (url.pathname === "/ws/2/work") {
    json(response, 200, WORK_SEARCH);
    return;
  }
  if (url.pathname === `/ws/2/work/${WORK_ID}`) {
    json(response, 200, WORK_ENTITY);
    return;
  }
  json(response, 404, { error: "not found" });
}

let app: E2eApp;
let stubServer: http.Server;
let stubBase = "";

before(async () => {
  stubServer = http.createServer(listener);
  await new Promise<void>((resolve) => stubServer.listen(0, "127.0.0.1", resolve));
  stubBase = `http://127.0.0.1:${(stubServer.address() as { port: number }).port}`;

  app = await startE2eApp({
    // No ambient provider: the one this spec injects is the only one.
    env: { FREEBOOTARR_CONTACT_URL: "", FREEBOOTARR_TMDB_API_KEY: "" },
    setup: (core) => ({
      metadata: {
        providers: new Map([
          [
            "musicbrainz",
            new core.MusicBrainzProvider({
              userAgent: USER_AGENT,
              baseUrl: `${stubBase}/ws/2`,
              throttle: { intervalMs: 0 },
              cache: false,
            }),
          ],
        ]),
      },
    }),
  });
});

after(async () => {
  await app.close();
  await new Promise<void>((resolve) => stubServer.close(() => resolve()));
});

test("the route names work and forwards its search to the work index", async () => {
  const seenBefore = seen.length;
  const found = await callJson(
    app,
    `/api/metadata/musicbrainz/search?kind=work&title=${encodeURIComponent(WORK_TITLE)}&limit=5`,
  );
  assert.equal(found.status, 200, JSON.stringify(found.body));
  assert.equal(found.body.provider, "musicbrainz");
  assert.equal(found.body.kind, "work");
  assert.equal(found.body.title, WORK_TITLE);

  const candidate = found.body.candidates[0];
  assert.ok(candidate, "the search returns the stub's one candidate");
  assert.equal(candidate.providerId, WORK_ID);
  assert.equal(candidate.kind, "work");
  assert.equal(candidate.name, WORK_TITLE);
  assert.equal(candidate.score, 100);
  assert.equal(candidate.confidence, 1);

  const forwarded = seen.slice(seenBefore);
  assert.equal(forwarded.length, 1, "one search, one upstream request");
  const request = forwarded[0];
  assert.ok(request);
  assert.equal(request.method, "GET");
  assert.equal(request.pathname, "/ws/2/work");
  assert.equal(request.query.get("query"), `work:"${WORK_TITLE}"`);
  assert.equal(request.query.get("limit"), "5");
  assert.equal(request.query.get("fmt"), "json");
});

test("a work lookup and alias read reach the work entity path", async () => {
  const seenBefore = seen.length;
  const entity = await callJson(
    app,
    `/api/metadata/musicbrainz/entity?kind=work&id=${WORK_ID}`,
  );
  assert.equal(entity.status, 200, JSON.stringify(entity.body));
  assert.equal(entity.body.kind, "work");
  assert.equal(entity.body.title, WORK_TITLE);
  assert.equal(entity.body.type, "Symphony");
  assert.equal(entity.body.language, "zxx");

  const aliases = await callJson(
    app,
    `/api/metadata/musicbrainz/aliases?kind=work&id=${WORK_ID}`,
  );
  assert.equal(aliases.status, 200, JSON.stringify(aliases.body));
  assert.equal(aliases.body.aliases.length, 1);
  assert.equal(aliases.body.aliases[0].name, "Ninth Symphony");

  const forwarded = seen.slice(seenBefore);
  assert.deepEqual(
    forwarded.map((request) => request.pathname),
    [`/ws/2/work/${WORK_ID}`, `/ws/2/work/${WORK_ID}`],
  );
  assert.deepEqual(forwarded[1]?.query.getAll("inc"), ["aliases"]);
});

test("a kind outside core's vocabulary is refused before the provider is asked", async () => {
  const seenBefore = seen.length;
  for (const route of [
    `/api/metadata/musicbrainz/search?kind=trailer&title=${encodeURIComponent(WORK_TITLE)}`,
    `/api/metadata/musicbrainz/entity?kind=trailer&id=${WORK_ID}`,
  ]) {
    const refused = await callJson(app, route);
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
    assert.equal(refused.body.error.message, REFUSAL);
    assert.equal(refused.body.error.details, undefined);
  }
  assert.equal(seen.length, seenBefore, "a refused kind never reaches the upstream");
});

test("the injected provider is the one the route advertises", async () => {
  const listed = await callJson(app, "/api/metadata");
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  assert.equal(listed.body.providers.includes("musicbrainz"), true);
});
