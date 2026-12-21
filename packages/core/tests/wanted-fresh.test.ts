/**
 * The fresh-releases source, driven offline.
 *
 * Every transport is an injected fake, so the source is exercised through the
 * same shared HTTP client the container uses without opening a socket. The
 * parser is tested directly for the gates, because a gate is a rule about a
 * row, not about a request.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { HttpError } from "../src/http/index.js";
import type { DiscoveryContext, DiscoveryTaste } from "../src/wanted/types.js";
import {
  createFreshSource,
  parseFreshReleases,
  type FreshSkipReason,
} from "../src/wanted/sources/fresh.js";

type FetchLike = typeof fetch;
type JsonRecord = Record<string, unknown>;

interface FakeReply {
  readonly status?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly json?: unknown;
  readonly text?: string;
  /** A transport failure rather than an HTTP answer. */
  readonly throws?: Error;
}

interface RecordedCall {
  readonly url: URL;
  readonly init: RequestInit | undefined;
}

interface FakeTransport {
  readonly fetch: FetchLike;
  readonly calls: readonly RecordedCall[];
}

function fakeTransport(handler: (url: URL, index: number) => FakeReply): FakeTransport {
  const calls: RecordedCall[] = [];
  const implementation = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    calls.push({ url, init });
    const reply = handler(url, calls.length - 1);
    if (reply.throws !== undefined) throw reply.throws;
    return new Response(reply.text ?? JSON.stringify(reply.json ?? {}), {
      status: reply.status ?? 200,
      headers: { "content-type": "application/json", ...reply.headers },
    });
  };
  return { fetch: implementation, calls };
}

const TASTE: DiscoveryTaste = {
  preferredGenres: {},
  extraGenres: [],
  excludeGenres: [],
  seedArtists: [],
  blockedArtists: [],
  genreTopN: 25,
};

function context(limit = 50): DiscoveryContext {
  return { limit, now: "2026-12-05T00:00:00.000Z", taste: TASTE };
}

function row(overrides: JsonRecord = {}): JsonRecord {
  return {
    artist_credit_name: "A Band",
    artist_mbids: ["artist-1"],
    release_name: "An Album",
    release_group_mbid: "group-1",
    release_mbid: "release-1",
    release_date: "2026-12-01",
    release_group_primary_type: "Album",
    ...overrides,
  };
}

function week(rows: readonly unknown[]): unknown {
  return { payload: { releases: rows } };
}

test("the parser applies the type, date, artist and duplicate gates", () => {
  const skipped: FreshSkipReason[] = [];
  const found = parseFreshReleases(
    week([
      row({
        release_group_mbid: "group-first",
        release_mbid: "release-first",
        artist_mbids: ["artist-first"],
        artist_credit_name: "First Artist",
        release_name: "First Album",
        release_date: "2026-12-01",
      }),
      row({
        release_group_mbid: "group-second",
        release_mbid: "release-second",
        artist_mbids: ["artist-second"],
        artist_credit_name: "Second Artist",
        release_name: "Second Record",
        release_date: "2026-11-30T00:00:00Z",
        release_group_primary_type: "EP",
      }),
      row({ release_group_mbid: "group-single", release_group_primary_type: "Single" }),
      row({ release_group_mbid: "group-year", release_date: "2026" }),
      row({ release_group_mbid: "group-no-artist", artist_mbids: [] }),
      row({
        release_group_mbid: "group-first",
        release_mbid: "release-first-reprint",
        artist_mbids: ["artist-first"],
      }),
    ]),
    { onSkip: (reason) => skipped.push(reason) },
  );

  assert.deepEqual(
    found.map((candidate) => candidate.releaseId),
    ["group-first", "group-second"],
  );
  assert.equal(found[0]?.artistId, "artist-first");
  assert.equal(found[0]?.artist, "First Artist");
  assert.equal(found[0]?.title, "First Album");
  assert.equal(found[0]?.released, "2026-12-01");
  assert.equal(found[1]?.releaseType, "ep");
  assert.deepEqual(skipped, ["release-type", "date-precision", "artist-identity", "duplicate"]);
});

test("the parser maps the primary and secondary release types", () => {
  const [ep] = parseFreshReleases(
    week([
      row({
        release_group_primary_type: "EP",
        release_group_secondary_types: ["Compilation", "Live"],
      }),
    ]),
  );
  assert.equal(ep?.releaseType, "ep");
  assert.deepEqual(ep?.secondaryTypes, ["Compilation", "Live"]);

  const [plain] = parseFreshReleases(week([row()]));
  assert.equal(plain?.releaseType, "album");
  assert.equal(Object.hasOwn(plain, "secondaryTypes"), false);
});

test("release tags on a fresh row become genre evidence without a lookup", () => {
  const [tagged] = parseFreshReleases(
    week([
      row({
        release_tags: ["Electronic", "ambient", "  ambient  ", "", "x".repeat(61), 42],
      }),
    ]),
  );
  assert.deepEqual(tagged?.genres, ["Electronic", "ambient"]);

  const [plain] = parseFreshReleases(week([row({ release_tags: [] })]));
  assert.equal(Object.hasOwn(plain ?? {}, "genres"), false);
});

test("a row without a release-group MBID falls back to its release MBID", () => {
  const [candidate] = parseFreshReleases(
    week([row({ release_group_mbid: null, release_mbid: "release-only" })]),
  );
  assert.equal(candidate?.releaseId, "release-only");

  const skipped: FreshSkipReason[] = [];
  const found = parseFreshReleases(
    week([row({ release_group_mbid: "", release_mbid: "" })]),
    { onSkip: (reason) => skipped.push(reason) },
  );
  assert.deepEqual(found, []);
  assert.deepEqual(skipped, ["release-identity"]);
});

test("a malformed row never aborts the rest of the payload", () => {
  const unreadable: JsonRecord = {};
  Object.defineProperty(unreadable, "artist_mbids", {
    get() {
      throw new Error("unreadable row");
    },
  });

  const skipped: FreshSkipReason[] = [];
  const found = parseFreshReleases(week([null, "text", 7, [], unreadable, row()]), {
    onSkip: (reason) => skipped.push(reason),
  });

  assert.deepEqual(
    found.map((candidate) => candidate.releaseId),
    ["group-1"],
  );
  assert.deepEqual(skipped, ["malformed", "malformed", "malformed", "malformed", "malformed"]);
});

test("a payload with an unexpected shape is an invalid-response error", () => {
  const shapes: readonly unknown[] = [
    null,
    undefined,
    42,
    "text",
    [],
    {},
    { payload: null },
    { payload: [] },
    { payload: {} },
    { payload: { releases: null } },
    { payload: { releases: {} } },
  ];
  for (const payload of shapes) {
    assert.throws(
      () => parseFreshReleases(payload),
      (error: unknown) => HttpError.is(error) && error.kind === "invalid-response",
      `expected invalid-response for ${String(JSON.stringify(payload))}`,
    );
  }
});

test("an empty window is an empty list, and an empty type list keeps every type", () => {
  assert.deepEqual(parseFreshReleases({ payload: { releases: [] } }), []);

  const found = parseFreshReleases(
    week([
      row({ release_group_mbid: "group-single", release_group_primary_type: "Single" }),
      row({ release_group_mbid: "group-album" }),
    ]),
    { releaseTypes: [] },
  );
  assert.equal(found.length, 2);
});

test("the source requests the configured window from the shared client", async () => {
  const transport = fakeTransport(() => ({ json: week([row()]) }));
  const source = createFreshSource({
    fetch: transport.fetch,
    now: () => new Date("2026-12-05T00:00:00.000Z"),
    userAgent: "Freebootarr test/1.0",
  });

  assert.equal(source.id, "listenbrainz-fresh");
  assert.equal(source.label, "ListenBrainz fresh releases");

  const found = await source.fetch(context());
  assert.equal(found.length, 1);
  assert.equal(transport.calls[0]?.url.origin, "https://api.listenbrainz.org");
  assert.equal(transport.calls[0]?.url.pathname, "/1/explore/fresh-releases/");
  assert.equal(transport.calls[0]?.url.searchParams.get("days"), "7");
  assert.equal(
    new Headers(transport.calls[0]?.init?.headers).get("user-agent"),
    "Freebootarr test/1.0",
  );

  const fortnight = createFreshSource({ days: 14, fetch: transport.fetch });
  await fortnight.fetch(context());
  assert.equal(transport.calls[1]?.url.searchParams.get("days"), "14");
});

test("the source forwards its release-type filter to the parser", async () => {
  const transport = fakeTransport(() => ({
    json: week([
      row({ release_group_mbid: "group-album", release_group_primary_type: "Album" }),
      row({
        release_group_mbid: "group-single",
        release_mbid: "release-single",
        release_group_primary_type: "Single",
      }),
    ]),
  }));
  const source = createFreshSource({ fetch: transport.fetch, releaseTypes: ["single"] });
  const found = await source.fetch(context());
  assert.deepEqual(
    found.map((candidate) => candidate.releaseId),
    ["group-single"],
  );
});

test("days must be a positive integer", () => {
  assert.throws(() => createFreshSource({ days: 0 }), RangeError);
  assert.throws(() => createFreshSource({ days: 2.5 }), RangeError);
  assert.throws(() => createFreshSource({ days: Number.NaN }), RangeError);
});
