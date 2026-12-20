import assert from "node:assert/strict";
import { test } from "node:test";

import { HttpError } from "../src/http/index.js";
import {
  DEFAULT_DEEZER_GENRES,
  DEEZER_GENRE_LABELS,
  createDeezerAlbumChartSource,
  createDeezerAlbumChartSources,
  fetchChartSignals,
  normaliseChartArtist,
  parseDeezerAlbums,
} from "../src/wanted/sources/charts.js";
import type { DiscoveryContext } from "../src/wanted/types.js";

function discoveryContext(): DiscoveryContext {
  return {
    limit: 25,
    now: "2026-12-05T05:00:00.000Z",
    taste: {
      preferredGenres: {},
      extraGenres: [],
      excludeGenres: [],
      seedArtists: [],
      blockedArtists: [],
      genreTopN: 40,
    },
  };
}

interface FakeCall {
  readonly url: URL;
  readonly init: RequestInit | undefined;
}

type FakeHandler = (url: URL) => Response | Promise<Response>;

interface FakeFetch {
  readonly calls: FakeCall[];
  readonly fetch: typeof fetch;
}

/** Records every request and answers from a handler; nothing leaves the process. */
function fakeFetch(handler: FakeHandler): FakeFetch {
  const calls: FakeCall[] = [];
  const impl = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const href =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(href);
    calls.push({ url, init });
    return handler(url);
  };
  return { calls, fetch: impl };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function appleFeed(artists: readonly string[]): Response {
  return json({
    feed: {
      results: artists.map((artistName, index) => ({
        artistName,
        name: `Track ${index + 1}`,
      })),
    },
  });
}

function deezerTracks(artists: readonly string[]): Response {
  return json({
    data: artists.map((artist, index) => ({
      artist: { name: artist },
      title: `Track ${index + 1}`,
    })),
  });
}

test("a Deezer album chart maps position and record_type and drops a compilation", () => {
  const candidates = parseDeezerAlbums(
    {
      data: [
        { id: 1, title: "First", position: 1, record_type: "album", artist: { name: "Artist One" } },
        { id: 2, title: "Second", position: 6, record_type: "EP", artist: { name: "Artist Two" } },
        {
          id: 3,
          title: "Third",
          position: 5,
          record_type: "compilation",
          artist: { name: "Artist Three" },
        },
        { id: 4, title: "Fourth", position: 6, record_type: "single", artist: { name: "Artist Four" } },
        { id: 5, title: "Fifth", position: 11, record_type: "", artist: { name: "Artist Five" } },
        { title: "Sixth", position: 21, record_type: "album", artist: { name: "Artist Six" } },
        { id: 7, title: "Seventh", position: 9, record_type: "album", artist: { name: "" } },
        { id: 8, title: "Eighth", record_type: "album", artist: { name: "Artist Eight" } },
        { id: 9, title: "", position: 10, record_type: "album", artist: { name: "Artist Nine" } },
      ],
    },
    85,
  );

  assert.deepEqual(
    candidates.map((candidate) => [
      candidate.releaseId,
      candidate.artist,
      candidate.title,
      candidate.chart,
    ]),
    [
      ["deezer:1", "Artist One", "First", 1],
      ["deezer:2", "Artist Two", "Second", 0.5],
      ["deezer:5", "Artist Five", "Fifth", 0],
      ["deezer:Artist Six:Sixth", "Artist Six", "Sixth", 0],
      ["deezer:8", "Artist Eight", "Eighth", 1],
    ],
  );
  for (const candidate of candidates) {
    assert.deepEqual(candidate.genres, ["Alternative"]);
    assert.equal("released" in candidate, false);
  }
});

test("a chart position becomes the 0..1 chart score the music policy expects", () => {
  const candidates = parseDeezerAlbums(
    {
      data: [
        { id: 1, title: "First", position: 1, record_type: "album", artist: { name: "Artist" } },
        { id: 2, title: "Sixth", position: 6, record_type: "album", artist: { name: "Artist" } },
        { id: 3, title: "Eleventh", position: 11, record_type: "album", artist: { name: "Artist" } },
        { id: 4, title: "Beyond", position: 21, record_type: "album", artist: { name: "Artist" } },
      ],
    },
    85,
  );

  assert.deepEqual(
    candidates.map((candidate) => candidate.chart),
    [1, 0.5, 0, 0],
  );
});

test("a genre source requests that genre and the configured entry count", async () => {
  const fake = fakeFetch(() =>
    json({
      data: [
        { id: 11, title: "Album", position: 2, record_type: "album", artist: { name: "Artist" } },
      ],
    }),
  );
  const source = createDeezerAlbumChartSource(85, { deezerEntries: 7, fetch: fake.fetch });

  assert.equal(source.id, "deezer-85");
  assert.equal(source.label, "Deezer album chart — Alternative");

  const candidates = await source.fetch(discoveryContext());

  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0]?.url.origin, "https://api.deezer.com");
  assert.equal(fake.calls[0]?.url.pathname, "/chart/85/albums");
  assert.equal(fake.calls[0]?.url.searchParams.get("limit"), "7");
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]?.releaseId, "deezer:11");
});

test("the source dates a chart album with the run's day; the parser stays date-free", async () => {
  const payload = {
    data: [
      { id: 41, title: "Album", position: 1, record_type: "album", artist: { name: "Artist" } },
    ],
  };
  const fake = fakeFetch(() => json(payload));
  const source = createDeezerAlbumChartSource(152, { fetch: fake.fetch });

  const [candidate] = await source.fetch(discoveryContext());
  assert.equal(candidate?.released, "2026-12-05");

  const [parsed] = parseDeezerAlbums(payload, 152);
  assert.equal("released" in (parsed ?? {}), false);
});

test("the genre label is the candidate's genre, for every configured id", async () => {
  const fake = fakeFetch(() =>
    json({
      data: [
        { id: 30, title: "Album", position: 1, record_type: "album", artist: { name: "Artist" } },
      ],
    }),
  );
  const source = createDeezerAlbumChartSource(169, { fetch: fake.fetch });
  const candidates = await source.fetch(discoveryContext());

  assert.deepEqual(candidates[0]?.genres, ["Soul & Funk"]);
  assert.deepEqual(DEEZER_GENRE_LABELS, {
    464: "Metal",
    152: "Rock",
    85: "Alternative",
    106: "Electro",
    113: "Dance",
    116: "Rap",
    132: "Pop",
    165: "R&B",
    169: "Soul & Funk",
    153: "Blues",
    466: "Folk",
  });
});

test("the factory builds one source per configured genre, and none when Deezer is off", () => {
  const defaults = createDeezerAlbumChartSources();
  assert.equal(defaults.length, 11);
  assert.deepEqual(
    defaults.map((source) => source.id),
    DEFAULT_DEEZER_GENRES.map((genre) => `deezer-${genre}`),
  );
  assert.equal(defaults[0]?.label, "Deezer album chart — Metal");

  const configured = createDeezerAlbumChartSources({ deezerGenres: [116, 85] });
  assert.deepEqual(
    configured.map((source) => source.id),
    ["deezer-116", "deezer-85"],
  );

  assert.deepEqual(createDeezerAlbumChartSources({ deezer: false }), []);
});

test("Apple and Deezer signals keep the best rank for a duplicated, differently spaced artist", async () => {
  const fake = fakeFetch((url) => {
    if (url.pathname.startsWith("/api/v2/se/")) {
      return appleFeed(["Dua Lipa", "Other Artist"]);
    }
    if (url.pathname.startsWith("/api/v2/gb/")) {
      return appleFeed(["British Artist"]);
    }
    return deezerTracks([" other   ARTIST ", "Dua Lipa"]);
  });

  const signals = await fetchChartSignals({
    appleCountries: ["se", "gb"],
    fetch: fake.fetch,
  });

  assert.deepEqual(
    new Map(signals),
    new Map([
      ["dua lipa", 1],
      ["other artist", 1],
      ["british artist", 1],
    ]),
  );
  assert.equal(normaliseChartArtist("  Dua   LIPA "), "dua lipa");
  assert.equal(normaliseChartArtist(undefined), "");
  assert.equal(fake.calls.length, 3);
});

test("a failing Apple country still yields the Deezer entries, and a wholly failed call is an empty map", async () => {
  const partial = fakeFetch((url) =>
    url.pathname.startsWith("/api/v2/")
      ? new Response("upstream down", { status: 500 })
      : deezerTracks(["Deezer Artist"]),
  );
  assert.deepEqual(
    new Map(await fetchChartSignals({ appleCountries: ["se", "gb"], fetch: partial.fetch })),
    new Map([["deezer artist", 1]]),
  );

  const dead = fakeFetch(() => new Response("upstream down", { status: 500 }));
  assert.deepEqual(new Map(await fetchChartSignals({ fetch: dead.fetch })), new Map());
});

test("an invalid 200 payload from a candidate source is an HttpError", async () => {
  const fake = fakeFetch(() => json({ error: { message: "no data here" } }));
  const source = createDeezerAlbumChartSource(464, { fetch: fake.fetch });

  await assert.rejects(source.fetch(discoveryContext()), (error: unknown) => {
    assert.equal(HttpError.is(error), true);
    return HttpError.is(error) && error.kind === "invalid-response";
  });
});
