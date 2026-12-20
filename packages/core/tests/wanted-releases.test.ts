import assert from "node:assert/strict";
import { test } from "node:test";

import { HttpError } from "../src/http/index.js";
import { SerialThrottle } from "../src/http/throttle.js";
import type { MusicReleaseCandidate } from "../src/wanted/domains/music.js";
import {
  createMusicBrainzReleaseSource,
  type ReleasesSourceOptions,
} from "../src/wanted/sources/releases.js";
import type { DiscoveryContext } from "../src/wanted/types.js";

import { at } from "./support-at.js";

const USER_AGENT = "Freebootarr-test/0.1 (test@freebootarr.invalid)";
const BASE_URL = "https://musicbrainz.test/ws/2";
const NOW = new Date(2026, 11, 5, 12, 0, 0);
const TODAY = "2026-12-05";
const START = "2026-11-28";

/** The domain may gain these two fields; the source emits them either way. */
type PortedCandidate = MusicReleaseCandidate & {
  readonly releaseType?: string;
  readonly secondaryTypes?: readonly string[];
};

const CONTEXT: DiscoveryContext = {
  limit: 500,
  now: NOW.toISOString(),
  taste: {
    preferredGenres: {},
    extraGenres: [],
    excludeGenres: [],
    seedArtists: [],
    blockedArtists: [],
    genreTopN: 10,
  },
};

interface FakeFetch {
  readonly calls: URL[];
  readonly fetch: typeof fetch;
}

function fakeFetch(handler: (url: URL) => Response | Promise<Response>): FakeFetch {
  const calls: URL[] = [];
  const impl: typeof fetch = async (input) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw);
    calls.push(url);
    return handler(url);
  };
  return { calls, fetch: impl };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function releaseGroup(
  overrides: Record<string, unknown> = {},
  id = "rg-1",
): Record<string, unknown> {
  return {
    id,
    title: `Title ${id}`,
    "primary-type": "Album",
    "secondary-types": [],
    "first-release-date": "2026-12-01",
    "artist-credit": [{ name: "An Artist", artist: { id: "artist-1", name: "An Artist" } }],
    ...overrides,
  };
}

function buildSource(
  fetchImpl: typeof fetch,
  overrides: Partial<ReleasesSourceOptions> = {},
): ReturnType<typeof createMusicBrainzReleaseSource> {
  return createMusicBrainzReleaseSource({
    baseUrl: BASE_URL,
    userAgent: USER_AGENT,
    fetch: fetchImpl,
    now: () => NOW,
    paceMs: 0,
    ...overrides,
  });
}

test("one page maps the fields a release candidate needs", async () => {
  const fake = fakeFetch(() =>
    jsonResponse({
      count: 2,
      "release-groups": [
        releaseGroup(
          {
            title: "Alpha",
            "primary-type": "EP",
            "secondary-types": ["Remaster"],
            "first-release-date": "2026-12-01",
          },
          "rg-alpha",
        ),
        releaseGroup(
          {
            title: "Beta",
            "first-release-date": "2026-11-30",
            "artist-credit": [{ name: "Credit Two", artist: { id: "artist-2" } }],
          },
          "rg-beta",
        ),
      ],
    }),
  );

  const source = buildSource(fake.fetch);
  const candidates = (await source.fetch(CONTEXT)) as readonly PortedCandidate[];

  assert.equal(source.id, "musicbrainz-new");
  assert.equal(source.label, "MusicBrainz new releases");
  assert.equal(candidates.length, 2);

  const alpha = at(candidates, 0);
  const beta = at(candidates, 1);
  assert.equal(alpha.releaseId, "rg-alpha");
  assert.equal(alpha.artistId, "artist-1");
  assert.equal(alpha.artist, "An Artist");
  assert.equal(alpha.title, "Alpha");
  assert.equal(alpha.released, "2026-12-01");
  assert.equal(alpha.releaseType, "EP");
  assert.deepEqual(alpha.secondaryTypes, ["Remaster"]);

  assert.equal(beta.releaseId, "rg-beta");
  assert.equal(beta.artistId, "artist-2");
  assert.equal(beta.artist, "Credit Two");
  assert.equal(beta.title, "Beta");
  assert.equal(beta.released, "2026-11-30");
  assert.equal(beta.releaseType, "Album");
  assert.deepEqual(beta.secondaryTypes, []);

  assert.equal(fake.calls.length, 1);
  const [request] = fake.calls;
  assert.ok(request);
  assert.equal(request.pathname, "/ws/2/release-group");
  assert.equal(
    request.searchParams.get("query"),
    `firstreleasedate:[${START} TO ${TODAY}] AND (primarytype:album OR primarytype:ep)`,
  );
  assert.equal(request.searchParams.get("fmt"), "json");
  assert.equal(request.searchParams.get("limit"), "100");
  assert.equal(request.searchParams.get("offset"), "0");
});

test("a compilation secondary type is filtered out", async () => {
  const fake = fakeFetch(() =>
    jsonResponse({
      count: 1,
      "release-groups": [releaseGroup({ "secondary-types": ["Compilation"] })],
    }),
  );

  const candidates = await buildSource(fake.fetch).fetch(CONTEXT);
  assert.equal(candidates.length, 0);
});

test("a year-only release date is filtered out", async () => {
  const fake = fakeFetch(() =>
    jsonResponse({
      count: 2,
      "release-groups": [
        releaseGroup({ "first-release-date": "2026" }, "rg-year"),
        releaseGroup({ "first-release-date": "2026-12" }, "rg-month"),
      ],
    }),
  );

  const candidates = await buildSource(fake.fetch).fetch(CONTEXT);
  assert.equal(candidates.length, 0);
});

test("a group without an artist id is filtered out", async () => {
  const fake = fakeFetch(() =>
    jsonResponse({
      count: 1,
      "release-groups": [
        releaseGroup({
          "artist-credit": [{ name: "No Id", artist: { name: "No Id" } }],
        }),
      ],
    }),
  );

  const candidates = await buildSource(fake.fetch).fetch(CONTEXT);
  assert.equal(candidates.length, 0);
});

test("a release total above one page requests the next page at offset 100", async () => {
  const waits: number[] = [];
  const firstPage = Array.from({ length: 100 }, (_, index) =>
    releaseGroup({ title: `Title ${index}` }, `rg-${index}`),
  );
  const fake = fakeFetch((url) => {
    if (url.searchParams.get("offset") === "0") {
      return jsonResponse({ count: 101, "release-groups": firstPage });
    }
    return jsonResponse({ count: 101, "release-groups": [releaseGroup({}, "rg-100")] });
  });

  const candidates = await buildSource(fake.fetch, {
    sleep: async (ms) => {
      waits.push(ms);
    },
  }).fetch(CONTEXT);

  assert.equal(candidates.length, 101);
  assert.equal(fake.calls.length, 2);
  assert.equal(fake.calls[1]?.searchParams.get("offset"), "100");
  assert.equal(fake.calls[1]?.searchParams.get("limit"), "100");
  // paceMs 0 means the pages are requested back-to-back.
  assert.deepEqual(waits, []);
});

test("pages are spaced by the configured pace", async () => {
  const waits: number[] = [];
  const fake = fakeFetch((url) =>
    jsonResponse({
      count: 2,
      "release-groups": [
        releaseGroup({}, url.searchParams.get("offset") === "0" ? "rg-first" : "rg-second"),
      ],
    }),
  );

  // A private queue over a recording clock: the process-wide one is shared by
  // design, so a test that asserted against it would be asserting about whichever
  // caller created it first. `now` advances as the sleep elapses — a frozen clock
  // makes `waitForSlot` re-check the same instant for ever, which is the hang the
  // memory rail then reports as a killed file.
  let clockMs = NOW.getTime();
  const source = buildSource(fake.fetch, {
    paceMs: 2_000,
    sleep: async (ms) => {
      waits.push(ms);
    },
    throttle: new SerialThrottle({
      intervalMs: 2_000,
      clock: {
        now: () => clockMs,
        sleep: async (ms) => {
          waits.push(ms);
          clockMs += ms;
        },
      },
    }),
  });
  const candidates = await source.fetch(CONTEXT);

  assert.equal(candidates.length, 2);
  assert.equal(waits.length, 1);
  const wait = at(waits, 0);
  assert.ok(wait >= 2_000);
  assert.ok(wait < 2_700);
});

test("a genre source tags its query and names itself after the genre", async () => {
  const fake = fakeFetch(() => jsonResponse({ count: 0, "release-groups": [] }));

  const source = buildSource(fake.fetch, { genre: "metal" });
  assert.equal(source.id, "musicbrainz-metal");
  assert.equal(source.label, "MusicBrainz genre metal");

  const candidates = await source.fetch(CONTEXT);
  assert.deepEqual(candidates, []);

  assert.equal(fake.calls.length, 1);
  const [request] = fake.calls;
  assert.ok(request);
  assert.equal(
    request.searchParams.get("query"),
    `firstreleasedate:[${START} TO ${TODAY}] AND (primarytype:album OR primarytype:ep) AND tag:"metal"`,
  );
});

test("a failing later page keeps the pages already collected", async () => {
  const fake = fakeFetch((url) => {
    if (url.searchParams.get("offset") === "0") {
      return jsonResponse({ count: 2, "release-groups": [releaseGroup({}, "rg-kept")] });
    }
    return new Response("busy", { status: 503 });
  });

  const candidates = await buildSource(fake.fetch, {
    sleep: async () => undefined,
  }).fetch(CONTEXT);

  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]?.releaseId, "rg-kept");
});

test("a rate-limited first page surfaces the shared transport error", async () => {
  const fake = fakeFetch(() => new Response("busy", { status: 503 }));

  const source = buildSource(fake.fetch, { sleep: async () => undefined });
  await assert.rejects(
    () => source.fetch(CONTEXT),
    (error: unknown) => HttpError.is(error) && error.status === 503,
  );
});

test("an invalid payload throws instead of yielding a short result", async () => {
  const fake = fakeFetch(() => jsonResponse({ count: 1, "release-groups": 42 }));

  await assert.rejects(() => buildSource(fake.fetch).fetch(CONTEXT), (error: unknown) => {
    return error instanceof TypeError && /release-groups must be an array/.test(error.message);
  });
});
