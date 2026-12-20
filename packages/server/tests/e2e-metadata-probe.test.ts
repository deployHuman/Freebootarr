/**
 * The credential probe: one cheap authenticated call, as data.
 *
 * A probe answers `{ ok, status, reason }` and nothing else. It is the step's
 * Test action, so what matters over HTTP is that a saved key is tested through
 * the provider it built, that a refusal keeps its status and its reason, and
 * that neither the response nor a provider without a key-only call invents a
 * success. The transport is a fake, so nothing here touches TMDb.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { callJson, postJson, startE2eApp, type E2eApp } from "./e2e-support.js";

const API_KEY = "test-probe-key-that-must-not-leak";

let app: E2eApp;
let upstreamStatus = 200;
const seen: URL[] = [];
const candidateSeen: { providerId: string; key: string }[] = [];

function fakeFetch(input: string | URL | Request): Promise<Response> {
  const url = new URL(
    typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
  );
  seen.push(url);
  let payload: unknown;
  if (url.hostname === "www.omdbapi.com") {
    payload =
      upstreamStatus === 200
        ? { Response: "True", imdbID: "tt0133093", Ratings: [], imdbRating: "8.7" }
        : { Response: "False", Error: "Invalid API key!" };
  } else if (url.hostname === "webservice.fanart.tv") {
    payload = upstreamStatus === 200 ? {} : { error: "Invalid API key" };
  } else if (url.hostname === "api.acoustid.org") {
    payload = upstreamStatus === 200 ? { status: "ok", results: [] } : { error: { code: 4 } };
  } else {
    payload =
      upstreamStatus === 200
        ? { images: { base_url: "http://image.test/" } }
        : { status_message: "Invalid API key" };
  }
  return Promise.resolve(
    new Response(JSON.stringify(payload), {
      status: upstreamStatus,
      headers: { "content-type": "application/json" },
    }),
  );
}

before(async () => {
  app = await startE2eApp({
    env: { FREEBOOTARR_TMDB_API_KEY: "" },
    setup: (core) => ({
      metadata: {
        providers: new Map([
          [
            "tmdb",
            new core.TmdbProvider({
              apiKey: API_KEY,
              fetch: fakeFetch,
              requestIntervalMs: 0,
              cacheTtlMs: 0,
            }),
          ],
        ]),
        ratings: new core.OmdbRatings(API_KEY, fakeFetch),
        fanarttv: new core.FanartTvClient({
          apiKey: API_KEY,
          fetch: fakeFetch,
          requestIntervalMs: 0,
          cacheTtlMs: 0,
        }),
        acoustid: {
          probe: () => core.probeAcoustIdKey(API_KEY, { fetch: fakeFetch }),
        },
        probeKey: async (providerId, key) => {
          candidateSeen.push({ providerId, key });
          return key === "accepted-candidate"
            ? { status: 200, reason: null }
            : { status: 401, reason: "TMDB refused the request for configuration" };
        },
        unavailable: [
          {
            providerId: "musicbrainz",
            reason: "not part of this spec",
          },
        ],
      },
    }),
  });
});

after(async () => {
  await app.close();
});

test("a probe answers ok with the provider's status", async () => {
  upstreamStatus = 200;
  const before = seen.length;

  const response = await postJson(app, "/api/metadata/providers/tmdb/probe", {});

  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual(response.body, { provider: "tmdb", ok: true, status: 200, reason: null });
  assert.equal(seen.length, before + 1, "one provider call");
  assert.ok(seen.at(-1)?.pathname.endsWith("/configuration"));
  assert.equal(JSON.stringify(response.body).includes(API_KEY), false, "the key never leaves");
});

test("a refused probe returns its status and reason, not a 500", async () => {
  upstreamStatus = 401;
  const response = await postJson(app, "/api/metadata/providers/tmdb/probe", {});

  assert.equal(response.status, 200, "the refusal is data the row renders");
  assert.equal(response.body.ok, false);
  assert.equal(response.body.status, 401);
  assert.match(String(response.body.reason), /TMDB refused/);
  assert.equal(JSON.stringify(response.body).includes(API_KEY), false);
  upstreamStatus = 200;
});

test("a provider with no key-only call refuses the probe by name", async () => {
  // MusicBrainz is named as unavailable in this spec, so it is a 503 with the
  // reason instead — the same answer a lookup gets.
  const response = await postJson(app, "/api/metadata/providers/musicbrainz/probe", {});
  assert.equal(response.status, 503);
  assert.match(String(response.body.error.message), /musicbrainz/);
});

test("stored OMDb, Fanart.tv and AcoustID keys answer through their probes", async () => {
  upstreamStatus = 200;
  for (const provider of ["omdb", "fanarttv", "acoustid"]) {
    const response = await postJson(app, `/api/metadata/providers/${provider}/probe`, {});
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.deepEqual(response.body, { provider, ok: true, status: 200, reason: null });
  }

  upstreamStatus = 401;
  const omdb = await postJson(app, "/api/metadata/providers/omdb/probe", {});
  assert.equal(omdb.body.ok, false);
  assert.equal(omdb.body.status, 401);
  assert.match(String(omdb.body.reason), /OMDb rejected/);
  const fanart = await postJson(app, "/api/metadata/providers/fanarttv/probe", {});
  assert.equal(fanart.body.ok, false);
  assert.equal(fanart.body.status, 401);
  assert.match(String(fanart.body.reason), /Fanart\.tv rejected/);
  assert.equal(JSON.stringify(fanart.body).includes(API_KEY), false, "the key never leaves");

  upstreamStatus = 400;
  const acoustid = await postJson(app, "/api/metadata/providers/acoustid/probe", {});
  assert.equal(acoustid.body.ok, false);
  assert.equal(acoustid.body.status, 400);
  assert.match(String(acoustid.body.reason), /AcoustID rejected/);
  upstreamStatus = 200;
});

test("a typed candidate key is probed without being saved", async () => {
  candidateSeen.length = 0;
  const accepted = await postJson(app, "/api/metadata/providers/tmdb/probe", {
    key: "accepted-candidate",
  });
  assert.equal(accepted.status, 200);
  assert.deepEqual(accepted.body, { provider: "tmdb", ok: true, status: 200, reason: null });
  assert.equal(JSON.stringify(accepted.body).includes("accepted-candidate"), false);

  const refused = await postJson(app, "/api/metadata/providers/tmdb/probe", {
    key: "rejected-candidate",
  });
  assert.equal(refused.body.ok, false);
  assert.equal(refused.body.status, 401);
  assert.deepEqual(candidateSeen, [
    { providerId: "tmdb", key: "accepted-candidate" },
    { providerId: "tmdb", key: "rejected-candidate" },
  ]);

  const blank = await postJson(app, "/api/metadata/providers/tmdb/probe", { key: "   " });
  assert.equal(blank.status, 400);
});

test("the probe is a POST, like every other action", async () => {
  const response = await callJson(app, "/api/metadata/providers/tmdb/probe");
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "POST");
});
