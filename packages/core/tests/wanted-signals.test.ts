import assert from "node:assert/strict";
import { test } from "node:test";

import { HttpError } from "../src/http/index.js";
import {
  fetchArtistGenres,
  fetchPopularity,
  normaliseArtistName,
  type GenreCache,
} from "../src/wanted/sources/signals.js";
import { at } from "./support-at.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function failure(status: number): Response {
  return new Response("provider failure", { status });
}

interface FakeHttp {
  readonly calls: string[];
  readonly fetch: typeof fetch;
}

/** A fetch that records every URL and never opens a socket. */
function fakeHttp(handler: (url: URL) => Response | Promise<Response>): FakeHttp {
  const calls: string[] = [];
  return {
    calls,
    fetch: async (input, _init) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      calls.push(url.toString());
      return handler(url);
    },
  };
}

test("normaliseArtistName folds accents, case and punctuation", () => {
  assert.equal(normaliseArtistName("Beyoncé"), "beyonce");
  assert.equal(normaliseArtistName("  Sigur Rós  "), "sigur ros");
  assert.equal(normaliseArtistName("MÖTLEY CRÜE!!!"), "motley crue");
  assert.equal(normaliseArtistName("AC/DC"), "ac dc");
  assert.equal(normaliseArtistName("The 1975"), "the 1975");
  assert.equal(normaliseArtistName("!!!"), "");
});

test("fetchPopularity maps mbids, skips rows without one and sends the range and count", async () => {
  const http = fakeHttp(() =>
    jsonResponse({
      payload: {
        artists: [
          { artist_mbid: "mbid-a", listen_count: 12 },
          { artist_mbid: "", listen_count: 5 },
          { listen_count: 7 },
          { artist_mbid: "mbid-b", listen_count: 3 },
        ],
      },
    }),
  );

  const chart = await fetchPopularity({
    fetch: http.fetch,
    listenbrainzBaseUrl: "https://lb.test/1",
    listenbrainzRange: "month",
    listenbrainzCount: 25,
  });

  assert.deepEqual(
    [...chart],
    [
      ["mbid-a", 12],
      ["mbid-b", 3],
    ],
  );
  assert.equal(http.calls.length, 1);
  const url = new URL(at(http.calls, 0));
  assert.equal(url.pathname, "/1/stats/sitewide/artists");
  assert.equal(url.searchParams.get("range"), "month");
  assert.equal(url.searchParams.get("count"), "25");
});

test("a failing ListenBrainz call yields an empty chart", async () => {
  const http = fakeHttp(() => failure(400));
  const chart = await fetchPopularity({
    fetch: http.fetch,
    listenbrainzBaseUrl: "https://lb.test/1",
  });
  assert.equal(chart.size, 0);
});

test("a malformed ListenBrainz 200 is an invalid-response HttpError", async () => {
  const http = fakeHttp(() => jsonResponse({ payload: { artists: "not-a-list" } }));
  await assert.rejects(
    fetchPopularity({ fetch: http.fetch, listenbrainzBaseUrl: "https://lb.test/1" }),
    (error: unknown) => HttpError.is(error) && error.kind === "invalid-response",
  );
});

test("fetchArtistGenres serves a fresh cache entry without a request", async () => {
  const now = new Date("2026-12-05T12:00:00.000Z");
  const cache: GenreCache = {
    tags: {
      "mbid-1": { tags: ["shoegaze", "dream pop"], ts: "2026-12-01T00:00:00.000Z" },
    },
  };
  const http = fakeHttp(() => {
    throw new Error("the fresh entry must not be fetched again");
  });

  const result = await fetchArtistGenres(["mbid-1"], cache, {
    baseUrl: "https://mb.test/ws/2",
    fetch: http.fetch,
    userAgent: "Freebootarr-test/1",
    now: () => now,
    paceMs: 0,
  });

  assert.deepEqual(result.genres.get("mbid-1"), ["shoegaze", "dream pop"]);
  assert.equal(http.calls.length, 0);
  assert.deepEqual(result.cache.tags["mbid-1"], cache.tags["mbid-1"]);
});

test("fetchArtistGenres falls back to a stale cached entry when the provider fails", async () => {
  const now = new Date("2026-12-05T12:00:00.000Z");
  const cache: GenreCache = {
    tags: { "mbid-1": { tags: ["post-punk"], ts: "2026-06-01T00:00:00.000Z" } },
  };
  const http = fakeHttp(() => failure(503));

  const result = await fetchArtistGenres(["mbid-1"], cache, {
    baseUrl: "https://mb.test/ws/2",
    fetch: http.fetch,
    userAgent: "Freebootarr-test/1",
    now: () => now,
    paceMs: 0,
  });

  assert.deepEqual(result.genres.get("mbid-1"), ["post-punk"]);
  assert.equal(http.calls.length, 1);
});

test("fetchArtistGenres stops after eight consecutive failures", async () => {
  const mbids = Array.from({ length: 20 }, (_, index) => `mbid-${index}`);
  const http = fakeHttp(() => failure(503));

  const result = await fetchArtistGenres(mbids, { tags: {} }, {
    baseUrl: "https://mb.test/ws/2",
    fetch: http.fetch,
    userAgent: "Freebootarr-test/1",
    now: () => new Date("2026-12-05T12:00:00.000Z"),
    paceMs: 0,
  });

  assert.equal(http.calls.length, 8);
  assert.equal(result.genres.size, 0);
});

test("fetchArtistGenres lowercases fetched tags and stamps the cache", async () => {
  const now = new Date("2026-12-05T12:00:00.000Z");
  const http = fakeHttp(() =>
    jsonResponse({ tags: [{ name: "Shoegaze" }, { name: "Dream Pop" }] }),
  );

  const result = await fetchArtistGenres(["mbid-1"], { tags: {} }, {
    baseUrl: "https://mb.test/ws/2",
    fetch: http.fetch,
    userAgent: "Freebootarr-test/1",
    now: () => now,
    paceMs: 0,
  });

  assert.deepEqual(result.genres.get("mbid-1"), ["shoegaze", "dream pop"]);
  assert.deepEqual(result.cache.tags["mbid-1"], {
    tags: ["shoegaze", "dream pop"],
    ts: "2026-12-05T12:00:00.000Z",
  });

  const url = new URL(at(http.calls, 0));
  assert.equal(url.pathname, "/ws/2/artist/mbid-1");
  assert.equal(url.searchParams.get("inc"), "tags");
  assert.equal(url.searchParams.get("fmt"), "json");
});
