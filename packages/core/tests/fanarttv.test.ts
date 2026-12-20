import { test } from "node:test";
import assert from "node:assert/strict";

import {
  FanartTvClient,
  ProviderError,
  parseFanartMovie,
  parseFanartTv,
} from "../src/metadata/index.js";

const API_KEY = "fanart-operator-key";

interface Call {
  readonly url: URL;
}

function fakeFetch(payload: unknown, calls: Call[], status = 200): typeof fetch {
  return async (input) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    calls.push({ url });
    return new Response(JSON.stringify(payload), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
}

const MOVIE = {
  moviebanner: [
    {
      id: "1",
      url: "https://assets.fanart.tv/fanart/movies/603/moviebanner/matrix-banner.jpg",
      lang: "en",
      likes: "4",
    },
  ],
  hdmovielogo: [
    {
      id: "2",
      url: "https://assets.fanart.tv/fanart/movies/603/hdmovielogo/matrix-logo.png",
      lang: "en",
      likes: "9",
    },
  ],
  movieclearart: [
    {
      id: "3",
      url: "https://assets.fanart.tv/fanart/movies/603/movieclearart/matrix-clearart.png",
      lang: "en",
      likes: "2",
    },
  ],
  moviedisc: [
    {
      id: "4",
      url: "https://assets.fanart.tv/fanart/movies/603/moviedisc/matrix-disc.png",
      lang: "en",
      likes: "1",
    },
  ],
  moviethumb: [
    {
      id: "5",
      url: "https://assets.fanart.tv/fanart/movies/603/moviethumb/matrix-thumb.jpg",
      lang: "en",
      likes: "3",
    },
  ],
};

test("a Fanart.tv movie payload maps banner, logo, clearart, disc and landscape", () => {
  const entries = parseFanartMovie(MOVIE);
  assert.deepEqual(
    entries.map((entry) => [entry.kind, entry.url.split("/").pop()]),
    [
      ["banner", "matrix-banner.jpg"],
      ["logo", "matrix-logo.png"],
      ["clearart", "matrix-clearart.png"],
      ["discart", "matrix-disc.png"],
      ["landscape", "matrix-thumb.jpg"],
    ],
  );
  assert.equal(entries[1]?.likes, 9);
  assert.equal(entries[1]?.language, "en");
});

test("a Fanart.tv TV payload maps show fields and rejects non-asset URLs", () => {
  const entries = parseFanartTv({
    tvbanner: [
      { url: "https://assets.fanart.tv/fanart/tv/1/tvbanner/show.jpg", lang: "en", likes: "2" },
      { url: "https://evil.example/fanart/x.jpg", lang: "en", likes: "99" },
    ],
    hdclearlogo: [{ url: "https://assets.fanart.tv/fanart/tv/1/hdclearlogo/show.png" }],
    clearart: [{ url: "https://assets.fanart.tv/fanart/tv/1/clearart/show.png" }],
    tvthumb: [{ url: "https://assets.fanart.tv/fanart/tv/1/tvthumb/show.jpg" }],
  });
  assert.deepEqual(
    entries.map((entry) => entry.kind),
    ["banner", "logo", "clearart", "landscape"],
  );
  assert.equal(entries[1]?.language, null);
});

test("a Fanart.tv probe accepts a key even when the probe title has no artwork and reports a refusal without it", async () => {
  const missingCalls: Call[] = [];
  const accepted = await new FanartTvClient({
    apiKey: API_KEY,
    requestIntervalMs: 0,
    fetch: fakeFetch({}, missingCalls, 404),
  }).probe();
  assert.deepEqual(accepted, { status: 404, reason: null });
  assert.equal(missingCalls[0]?.url.pathname, "/v3.2/movies/550");

  const refusedCalls: Call[] = [];
  const refused = await new FanartTvClient({
    apiKey: API_KEY,
    requestIntervalMs: 0,
    fetch: fakeFetch({ error: "Invalid API key" }, refusedCalls, 401),
  }).probe();
  assert.equal(refused.status, 401);
  assert.match(refused.reason ?? "", /rejected the configured API key/);
  assert.equal(JSON.stringify(refused).includes(API_KEY), false, "the key never leaves");
});

test("the client sends the key only in the query, caches the answer and turns 404 into no artwork", async () => {
  const calls: Call[] = [];
  const client = new FanartTvClient({
    apiKey: API_KEY,
    requestIntervalMs: 0,
    now: () => 1_700_000_000_000,
    fetch: fakeFetch(MOVIE, calls),
  });
  const first = await client.movie("603");
  const second = await client.movie("603");
  assert.equal(calls.length, 1);
  assert.equal(first.length, 5);
  assert.deepEqual(second, first);
  assert.equal(calls[0]?.url.hostname, "webservice.fanart.tv");
  assert.equal(calls[0]?.url.pathname, "/v3.2/movies/603");
  assert.equal(calls[0]?.url.searchParams.get("api_key"), API_KEY);

  const missing = new FanartTvClient({
    apiKey: API_KEY,
    requestIntervalMs: 0,
    fetch: fakeFetch({}, [], 404),
  });
  await assert.rejects(
    () => missing.series("81189"),
    (error: unknown) => ProviderError.is(error) && error.kind === "missing",
  );
});
