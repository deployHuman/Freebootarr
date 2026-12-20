import { createServer } from "node:http";
import assert from "node:assert/strict";
import { test } from "node:test";

import { CONFIG } from "../src/config/index.js";
import {
  MusicBrainzProvider,
  ProviderError,
  parseProviderUrl,
  type CachedPayload,
  type MusicBrainzOptions,
  type PayloadCacheStore,
  type ProviderEntity,
  type ProviderSubject,
  type SubjectKind,
} from "../src/metadata/index.js";

interface FakeRequest {
  readonly url: URL;
  readonly userAgent: string | undefined;
  readonly at: number;
}

interface FakeResponse {
  readonly status?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly json?: unknown;
  readonly text?: string;
}

type FakeHandler = (request: FakeRequest, index: number) => FakeResponse;

interface FakeMusicBrainz {
  readonly baseUrl: string;
  readonly requests: readonly FakeRequest[];
  close(): Promise<void>;
}

async function startFakeMusicBrainz(
  handler: FakeHandler,
  clock?: FakeClock,
): Promise<FakeMusicBrainz> {
  const requests: FakeRequest[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const recorded: FakeRequest = {
      url,
      userAgent:
        typeof request.headers["user-agent"] === "string"
          ? request.headers["user-agent"]
          : undefined,
      at: clock?.now() ?? Date.now(),
    };
    requests.push(recorded);

    let result: FakeResponse;
    try {
      result = handler(recorded, requests.length - 1);
    } catch (error) {
      response.statusCode = 500;
      response.end(JSON.stringify({ error: String(error) }));
      return;
    }

    response.statusCode = result.status ?? 200;
    response.setHeader("content-type", "application/json");
    for (const [name, value] of Object.entries(result.headers ?? {})) {
      response.setHeader(name, value);
    }
    response.end(result.text ?? JSON.stringify(result.json ?? {}));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("the fake MusicBrainz server did not bind a port");
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}/ws/2`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

class FakeClock {
  private current: number;

  constructor(start = 0) {
    this.current = start;
  }

  now(): number {
    return this.current;
  }

  async sleep(ms: number): Promise<void> {
    this.current += Math.max(0, ms);
  }

  advance(ms: number): void {
    this.current += ms;
  }
}

const FIXED_NOW = Date.UTC(2026, 11, 4, 19, 0, 0);

function buildProvider(
  baseUrl: string,
  overrides: Partial<MusicBrainzOptions> = {},
): MusicBrainzProvider {
  return new MusicBrainzProvider({
    userAgent: "Freebootarr-test/0.1",
    baseUrl,
    throttle: { intervalMs: 0 },
    now: () => FIXED_NOW,
    ...overrides,
  });
}

function subject(kind: SubjectKind, providerId: string): ProviderSubject {
  return { provider: "musicbrainz", providerId, kind };
}

function expectRelease(entity: ProviderEntity): Extract<ProviderEntity, { kind: "release" }> {
  if (entity.kind !== "release") assert.fail(`expected a release entity, got ${entity.kind}`);
  return entity;
}

function expectArtist(entity: ProviderEntity): Extract<ProviderEntity, { kind: "artist" }> {
  if (entity.kind !== "artist") assert.fail(`expected an artist entity, got ${entity.kind}`);
  return entity;
}

const RELEASE_FIXTURE = {
  id: "release-1",
  title: "The Studio Album",
  disambiguation: "2015 remaster",
  status: "Official",
  date: "2015-09",
  country: "GB",
  barcode: "602547123456",
  "release-group": {
    id: "release-group-1",
    title: "The Studio Album",
    "primary-type": "Album",
    "secondary-types": ["Remaster"],
    "first-release-date": "1973",
  },
  "label-info": [
    { "catalog-number": "CAT-001", label: { id: "label-1", name: "Harvest" } },
    { "catalog-number": "", label: null },
  ],
  media: [
    { format: "CD", "track-count": 10, position: 1 },
    { format: "CD", "track-count": 9, position: 2 },
    { format: "DVD", "track-count": 3, position: 3 },
  ],
  "artist-credit": [
    {
      name: "The Band",
      artist: { id: "artist-a", name: "The Band", "sort-name": "Band, The" },
      joinphrase: " & ",
    },
    {
      name: "A Guest",
      artist: { id: "artist-b", name: "A Guest", "sort-name": "Guest, A" },
      joinphrase: "",
    },
  ],
};

test("a release lookup is flattened into the provider-agnostic view", async (t) => {
  const fake = await startFakeMusicBrainz(() => ({ json: RELEASE_FIXTURE }));
  t.after(() => fake.close());
  const provider = buildProvider(fake.baseUrl);

  const entity = expectRelease(await provider.lookup(subject("release", "release-1")));

  assert.equal(fake.requests.length, 1);
  const request = fake.requests[0];
  assert.ok(request);
  assert.equal(request.url.pathname, "/ws/2/release/release-1");
  assert.equal(request.url.searchParams.get("fmt"), "json");
  assert.equal(
    request.url.searchParams.get("inc"),
    "artist-credits+labels+media+recordings+release-groups",
  );
  assert.match(request.userAgent ?? "", /^Freebootarr-test\//);

  assert.equal(entity.id, "release-1");
  assert.equal(entity.name, "The Studio Album");
  assert.equal(entity.title, "The Studio Album");
  assert.equal(entity.sortName, null);
  assert.equal(entity.disambiguation, "2015 remaster");
  assert.deepEqual(entity.providerIds, { musicbrainz: "release-1" });
  assert.equal(entity.fetchedAt, new Date(FIXED_NOW).toISOString());
  assert.equal(entity.score, null);
  assert.equal(entity.confidence, null);
  assert.deepEqual(entity.raw, RELEASE_FIXTURE);

  assert.deepEqual(entity.date, { value: "2015-09", precision: "month" });
  assert.equal(entity.country, "GB");
  assert.equal(entity.status, "Official");
  assert.equal(entity.barcode, "602547123456");

  assert.deepEqual(entity.labels, [
    { name: "Harvest", catalogueNumber: "CAT-001" },
    { name: null, catalogueNumber: null },
  ]);
  assert.deepEqual(entity.media, [
    { format: "CD", discCount: 2, trackCount: 19 },
    { format: "DVD", discCount: 1, trackCount: 3 },
  ]);
  assert.deepEqual(entity.releaseGroup, {
    id: "release-group-1",
    title: "The Studio Album",
    primaryType: "Album",
    secondaryTypes: ["Remaster"],
    firstReleaseDate: { value: "1973", precision: "year" },
  });
  assert.deepEqual(entity.credits, [
    { artistId: "artist-a", name: "The Band", role: "album-artist", order: 0 },
    { artistId: "artist-b", name: "A Guest", role: "album-artist", order: 1 },
  ]);
});

test("release dates keep day, month, year and unknown precision", async (t) => {
  const dates: Record<string, string | undefined> = {
    "release-day": "1973-11-09",
    "release-month": "1973-11",
    "release-year": "1973",
    "release-unknown": "????-??-??",
    "release-impossible": "1973-13-01",
  };
  const fake = await startFakeMusicBrainz((request) => {
    const id = request.url.pathname.split("/").at(-1) ?? "";
    return { json: { id, title: id, date: dates[id] } };
  });
  t.after(() => fake.close());
  const provider = buildProvider(fake.baseUrl);

  const expected = {
    "release-day": { value: "1973-11-09", precision: "day" },
    "release-month": { value: "1973-11", precision: "month" },
    "release-year": { value: "1973", precision: "year" },
    "release-unknown": { value: "", precision: "unknown" },
    "release-impossible": { value: "", precision: "unknown" },
  } as const;

  for (const [id, date] of Object.entries(expected)) {
    const entity = expectRelease(await provider.lookup(subject("release", id)));
    assert.deepEqual(entity.date, date, id);
  }
});

test("an artist search asks the alias index and reports the alias that matched", async (t) => {
  const fake = await startFakeMusicBrainz(() => ({
    json: {
      count: 2,
      artists: [
        {
          id: "artist-beatles",
          score: 100,
          name: "The Beatles",
          "sort-name": "Beatles, The",
          aliases: [
            { name: "ビートルズ", locale: "ja", primary: true, type: "Artist name" },
            { name: "Los Beatles", locale: "es", primary: false, type: "Artist name" },
          ],
        },
        {
          id: "artist-tribute",
          score: 92,
          name: "The Beatles Tribute",
          aliases: [],
        },
      ],
    },
  }));
  t.after(() => fake.close());
  const provider = buildProvider(fake.baseUrl);

  const candidates = await provider.search("artist", { artist: "ビートルズ" });

  const request = fake.requests[0];
  assert.ok(request);
  assert.equal(request.url.pathname, "/ws/2/artist");
  assert.equal(
    request.url.searchParams.get("query"),
    '(artist:"ビートルズ" OR alias:"ビートルズ")',
  );
  assert.equal(candidates[0]?.name, "The Beatles");
  assert.equal(candidates[0]?.matchedAlias, "ビートルズ");
  assert.equal(
    candidates[1]?.matchedAlias,
    null,
    "a hit that did not match through one of its aliases has nothing to explain",
  );
});

test("an artist search keeps the facts that tell two same-named hits apart", async (t) => {
  const fake = await startFakeMusicBrainz((request) => {
    if (request.url.pathname.startsWith("/ws/2/artist/")) {
      return {
        json: {
          id: "artist-linkin",
          name: "Linkin Park",
          "sort-name": "Linkin Park",
          type: "Group",
          country: "US",
          area: { id: "area-us", name: "United States" },
          "begin-area": { id: "area-la", name: "Agoura Hills" },
          "life-span": { begin: "1996", ended: false },
          genres: [{ name: "nu metal", count: 8 }],
          relations: [
            { type: "image", url: { resource: "https://example.test/other-artist.jpg" } },
            { type: "image", url: { resource: "https://commons.wikimedia.org/wiki/File:Band_photo.jpg" } },
          ],
          tags: [
            { name: "alternative rock", count: 9 },
            { name: "nu metal", count: 8 },
          ],
        },
      };
    }
    return {
      json: {
        count: 2,
        artists: [
          {
            id: "artist-linkin",
            score: 100,
            name: "Linkin Park",
            "sort-name": "Linkin Park",
            type: "Group",
            country: "US",
            area: { id: "area-us", name: "United States" },
            "begin-area": { id: "area-la", name: "Agoura Hills" },
            "life-span": { begin: "1996", ended: false },
            disambiguation: "American rock band",
            tags: [
              { name: "alternative rock", count: 9 },
              { name: "nu metal", count: 8 },
              { name: "alternative rock", count: 7 },
            ],
            aliases: [{ name: "Lincoln Park", type: "Search hint" }],
          },
          {
            id: "artist-parody",
            score: 70,
            name: "Linkin Park",
            "sort-name": "Linkin Park",
            disambiguation: "parody",
            "life-span": { ended: false },
            aliases: [],
          },
        ],
      },
    };
  });
  t.after(() => fake.close());
  const provider = buildProvider(fake.baseUrl);

  const candidates = await provider.search("artist", { artist: "Linkin Park" });

  assert.equal(candidates[0]?.primaryType, "Group", "the artist index calls the type `type`");
  assert.equal(candidates[0]?.country, "US");
  assert.equal(candidates[0]?.area, "United States");
  assert.equal(candidates[0]?.beginArea, "Agoura Hills");
  assert.deepEqual(candidates[0]?.lifeSpan, { begin: "1996", end: null, ended: false });
  assert.deepEqual(candidates[0]?.tags, ["alternative rock", "nu metal"]);
  assert.equal(candidates[1]?.primaryType, null);
  assert.equal(candidates[1]?.disambiguation, "parody");
  assert.equal(candidates[1]?.area, null, "an absent area is null, not an empty string");

  const entity = expectArtist(await provider.lookup(subject("artist", "artist-linkin"), ["genres", "tags", "url-rels"]));
  assert.equal(entity.area, "United States");
  assert.equal(entity.beginArea, "Agoura Hills");
  assert.deepEqual(entity.tags, ["alternative rock", "nu metal"]);
  assert.deepEqual(entity.genres, ["nu metal"]);
  assert.equal(entity.imageUrl, "https://commons.wikimedia.org/wiki/Special:FilePath/Band_photo.jpg?width=500");
});

test("a busy 503 says the service is busy, and a 429 says the caller was too fast", async (t) => {
  const fake = await startFakeMusicBrainz((request) => {
    const query = request.url.searchParams.get("query") ?? "";
    if (query.includes("busy")) {
      // MusicBrainz answers overload this way: 503 and a one-second wait.
      return {
        status: 503,
        headers: { "retry-after": "1" },
        json: { error: "The MusicBrainz web server is currently busy." },
      };
    }
    return { status: 429, headers: { "retry-after": "2" }, json: { error: "rate limited" } };
  });
  t.after(() => fake.close());
  const provider = buildProvider(fake.baseUrl);

  await assert.rejects(provider.search("artist", { title: "busy" }), (error) => {
    assert.ok(ProviderError.is(error));
    assert.match(error.message, /is busy/);
    assert.doesNotMatch(error.message, /rate-limited/, "a busy service is not the caller's pace");
    return true;
  });

  await assert.rejects(provider.search("artist", { title: "too fast" }), (error) => {
    assert.ok(ProviderError.is(error));
    assert.equal(error.kind, "rate-limited");
    assert.match(error.message, /rate-limited/);
    return true;
  });
});

test("a release-group search maps the query and keeps provider scores", async (t) => {
  const fake = await startFakeMusicBrainz(() => ({
    json: {
      count: 2,
      "release-groups": [
        {
          id: "rg-1",
          score: 100,
          title: "Kid A",
          "primary-type": "Album",
          "secondary-types": [],
          "first-release-date": "2000-10-02",
          "artist-credit": [
            {
              artist: { id: "artist-1", name: "Radiohead" },
              name: "Radiohead",
              joinphrase: "",
            },
          ],
        },
        {
          id: "rg-2",
          score: "87",
          title: "Kid A",
          "primary-type": "Album",
          "secondary-types": ["Remaster"],
          "first-release-date": "2000",
          "artist-credit": [
            { artist: { id: "artist-1", name: "Radiohead" }, joinphrase: " & " },
            { artist: { id: "artist-2", name: "Guest" }, name: "Guest" },
          ],
        },
      ],
    },
  }));
  t.after(() => fake.close());
  const provider = buildProvider(fake.baseUrl);

  const candidates = await provider.search("release-group", {
    title: "Kid A",
    artist: "Radiohead",
    limit: 5,
  });

  const request = fake.requests[0];
  assert.ok(request);
  assert.equal(request.url.pathname, "/ws/2/release-group");
  assert.equal(request.url.searchParams.get("query"), 'releasegroup:"Kid A" AND artist:"Radiohead"');
  assert.equal(request.url.searchParams.get("limit"), "5");
  assert.equal(request.url.searchParams.get("fmt"), "json");

  assert.equal(candidates.length, 2);
  const first = candidates[0];
  const second = candidates[1];
  assert.ok(first);
  assert.ok(second);

  assert.equal(first.provider, "musicbrainz");
  assert.equal(first.providerId, "rg-1");
  assert.equal(first.kind, "release-group");
  assert.equal(first.name, "Kid A");
  assert.equal(first.sortName, null);
  assert.equal(first.disambiguation, null);
  assert.equal(first.score, 100);
  assert.equal(first.confidence, 1);
  assert.equal(first.artist, "Radiohead");
  assert.deepEqual(first.date, { value: "2000-10-02", precision: "day" });
  assert.equal(first.primaryType, "Album");
  assert.deepEqual(first.secondaryTypes, []);

  assert.equal(second.providerId, "rg-2");
  assert.equal(second.score, 87);
  assert.equal(second.confidence, 0.87);
  assert.equal(second.artist, "Radiohead & Guest");
  assert.deepEqual(second.date, { value: "2000", precision: "year" });
  assert.deepEqual(second.secondaryTypes, ["Remaster"]);

  await provider.search("release-group", { releaseGroup: "Kid A" });
  const releaseGroupRequest = fake.requests[1];
  assert.ok(releaseGroupRequest);
  assert.equal(
    releaseGroupRequest.url.searchParams.get("query"),
    'releasegroup:"Kid A"',
  );
  assert.equal(releaseGroupRequest.url.searchParams.get("limit"), "25");
});

test("provider aliases are read for artists and works, and empty elsewhere", async (t) => {
  const artist = {
    id: "artist-1",
    name: "Björk",
    "sort-name": "Björk",
    disambiguation: "",
    type: "Person",
    country: "IS",
    "life-span": { begin: "1965-11-21", ended: false },
    aliases: [
      {
        name: "Björk Guðmundsdóttir",
        "sort-name": "Björk Guðmundsdóttir",
        locale: "is",
        type: "Artist name",
        primary: true,
        begin: "1965",
        end: "",
      },
    ],
  };
  const fake = await startFakeMusicBrainz(() => ({ json: artist }));
  t.after(() => fake.close());
  const provider = buildProvider(fake.baseUrl);

  const entity = expectArtist(await provider.lookup(subject("artist", "artist-1")));
  const expected = [
    {
      name: "Björk Guðmundsdóttir",
      sortName: "Björk Guðmundsdóttir",
      locale: "is",
      type: "Artist name",
      primary: true,
      begin: "1965",
      end: null,
    },
  ];

  assert.deepEqual(entity.aliases, expected);
  assert.equal(entity.type, "Person");
  assert.equal(entity.country, "IS");
  assert.deepEqual(entity.lifeSpan, {
    begin: "1965-11-21",
    end: null,
    ended: false,
  });

  const cachedAliases = await provider.aliases("artist", "artist-1");
  assert.deepEqual(cachedAliases, expected);
  assert.equal(fake.requests.length, 1, "the alias lookup should reuse the cached artist payload");

  const workAliases = await provider.aliases("work", "work-1");
  assert.deepEqual(workAliases, expected);
  const workRequest = fake.requests[1];
  assert.ok(workRequest);
  assert.equal(workRequest.url.pathname, "/ws/2/work/work-1");
  assert.deepEqual(workRequest.url.searchParams.getAll("inc"), ["aliases"]);

  const releaseGroupAliases = await provider.aliases("release-group", "rg-1");
  assert.deepEqual(releaseGroupAliases, []);
  assert.equal(fake.requests.length, 2, "kinds without provider aliases must not issue a request");
});

test("a 404 is a recorded missing fact, not a cached success", async (t) => {
  const fake = await startFakeMusicBrainz(() => ({
    status: 404,
    json: { error: "Not Found" },
  }));
  t.after(() => fake.close());
  const provider = buildProvider(fake.baseUrl);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    await assert.rejects(provider.lookup(subject("release", "deleted-release")), (error) => {
      assert.ok(ProviderError.is(error));
      assert.equal(error.kind, "missing");
      assert.equal(error.status, 404);
      return true;
    });
  }

  assert.equal(fake.requests.length, 2, "a 404 must be asked again, never cached as a hit");
});

test("a 503 is unavailable, distinct from a missing id", async (t) => {
  const fake = await startFakeMusicBrainz(() => ({
    status: 503,
    json: { error: "Service Unavailable" },
  }));
  t.after(() => fake.close());
  const provider = buildProvider(fake.baseUrl);

  await assert.rejects(provider.lookup(subject("release", "release-1")), (error) => {
    assert.ok(ProviderError.is(error));
    assert.equal(error.kind, "unavailable");
    assert.equal(error.status, 503);
    assert.equal(error.retryAfterMs, null);
    return true;
  });
});

test("an expired credential is auth, not missing", async (t) => {
  const fake = await startFakeMusicBrainz(() => ({
    status: 401,
    json: { error: "Unauthorized" },
  }));
  t.after(() => fake.close());
  const provider = buildProvider(fake.baseUrl);

  await assert.rejects(provider.lookup(subject("release", "release-1")), (error) => {
    assert.ok(ProviderError.is(error));
    assert.equal(error.kind, "auth");
    assert.equal(error.status, 401);
    return true;
  });
});

test("sequential searches are spaced by the default throttle interval", async (t) => {
  const clock = new FakeClock();
  const fake = await startFakeMusicBrainz(
    () => ({ json: { count: 0, "release-groups": [] } }),
    clock,
  );
  t.after(() => fake.close());
  const provider = buildProvider(fake.baseUrl, {
    throttle: { clock },
    now: () => clock.now(),
  });

  await provider.search("release-group", { title: "First" });
  await provider.search("release-group", { title: "Second" });

  assert.deepEqual(
    fake.requests.map((request) => request.at),
    [0, CONFIG.provider.requestIntervalMs.default],
  );
});

test("Retry-After delays the whole queue, not only the failed call", async (t) => {
  const clock = new FakeClock();
  const fake = await startFakeMusicBrainz(
    (_request, index) =>
      index === 0
        ? {
            status: 429,
            headers: { "retry-after": "3" },
            json: { error: "rate limited" },
          }
        : { json: { count: 0, "release-groups": [] } },
    clock,
  );
  t.after(() => fake.close());
  const provider = buildProvider(fake.baseUrl, {
    throttle: { intervalMs: 2_000, clock },
    now: () => clock.now(),
  });

  await assert.rejects(provider.search("release-group", { title: "First" }), (error) => {
    assert.ok(ProviderError.is(error));
    assert.equal(error.kind, "rate-limited");
    assert.equal(error.retryAfterMs, 3_000);
    return true;
  });

  await provider.search("release-group", { title: "Second" });
  await provider.search("release-group", { title: "Third" });

  assert.deepEqual(
    fake.requests.map((request) => request.at),
    [0, 3_000, 5_000],
  );
});

test("a malformed payload is invalid-response and never a half-filled entity", async (t) => {
  const fake = await startFakeMusicBrainz((request) => {
    if (request.url.pathname.endsWith("/release/release-broken")) {
      return { json: { id: "release-broken", title: 42 } };
    }
    if (request.url.pathname.endsWith("/release/release-html")) {
      return { text: "<html>not json</html>" };
    }
    return { json: { "release-groups": "not-an-array" } };
  });
  t.after(() => fake.close());
  const provider = buildProvider(fake.baseUrl);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    await assert.rejects(provider.lookup(subject("release", "release-broken")), (error) => {
      assert.ok(ProviderError.is(error));
      assert.equal(error.kind, "invalid-response");
      return true;
    });
  }
  assert.equal(fake.requests.length, 2, "an unparseable payload must not be cached");

  await assert.rejects(provider.lookup(subject("release", "release-html")), (error) => {
    assert.ok(ProviderError.is(error));
    assert.equal(error.kind, "invalid-response");
    return true;
  });

  await assert.rejects(provider.search("release-group", { title: "Kid A" }), (error) => {
    assert.ok(ProviderError.is(error));
    assert.equal(error.kind, "invalid-response");
    return true;
  });
});

test("constructing without a user agent is refused", () => {
  assert.throws(() => new MusicBrainzProvider({ userAgent: "" }), /User-Agent/);
  assert.throws(() => new MusicBrainzProvider({ userAgent: "   " }), /User-Agent/);
  assert.throws(
    () => new MusicBrainzProvider({ userAgent: undefined as unknown as string }),
    /User-Agent/,
  );
});

test("a repeated lookup is one request until the cache ttl expires", async (t) => {
  const clock = new FakeClock(FIXED_NOW);
  const fake = await startFakeMusicBrainz(() => ({ json: RELEASE_FIXTURE }), clock);
  t.after(() => fake.close());
  const provider = buildProvider(fake.baseUrl, {
    now: () => clock.now(),
    cacheTtlMs: 1_000,
  });

  const first = expectRelease(await provider.lookup(subject("release", "release-1")));
  const second = expectRelease(await provider.lookup(subject("release", "release-1")));
  assert.equal(fake.requests.length, 1);
  assert.equal(second.fetchedAt, first.fetchedAt);

  clock.advance(1_001);
  const third = expectRelease(await provider.lookup(subject("release", "release-1")));
  assert.equal(fake.requests.length, 2);
  assert.equal(third.fetchedAt, new Date(FIXED_NOW + 1_001).toISOString());

  // The cache key includes the includes: a narrower entity is a different payload.
  const narrower = expectRelease(
    await provider.lookup(subject("release", "release-1"), ["artist-credits"]),
  );
  assert.equal(narrower.id, "release-1");
  assert.equal(fake.requests.length, 3);
  const narrowerRequest = fake.requests[2];
  assert.ok(narrowerRequest);
  assert.equal(narrowerRequest.url.searchParams.get("inc"), "artist-credits");
  await provider.lookup(subject("release", "release-1"), ["artist-credits"]);
  assert.equal(fake.requests.length, 3);
});

test("a provider URL names one entity, or nothing", () => {
  const id = "b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d";
  assert.deepEqual(parseProviderUrl(`https://musicbrainz.org/release/${id}`), {
    provider: "musicbrainz",
    kind: "release",
    providerId: id,
  });
  assert.deepEqual(
    parseProviderUrl(`https://www.musicbrainz.org/artist/${id.toUpperCase()}/?ref=copy#tracklist`),
    { provider: "musicbrainz", kind: "artist", providerId: id },
    "the www host, a trailing slash, a query and a fragment are all the same entity",
  );

  for (const rejected of [
    `http://musicbrainz.org/release/${id}`,
    `https://musicbrainz.org/release/${id}/discids`,
    `https://musicbrainz.org/search?query=x`,
    `https://musicbrainz.org/area/${id}`,
    `https://example.test/release/${id}`,
    `https://musicbrainz.org/release/not-a-uuid`,
    "release/" + id,
  ]) {
    assert.equal(parseProviderUrl(rejected), null, rejected);
  }
});

test("a transport failure says the provider could not be reached, not that it is unwell", async () => {
  const provider = new MusicBrainzProvider({
    userAgent: "Freebootarr test ( https://example.test )",
    throttle: { intervalMs: 0 },
    cache: false,
    timeoutMs: 500,
    fetch: async () => {
      throw new TypeError("fetch failed");
    },
  });

  await assert.rejects(
    () => provider.search("artist", { title: "Björk" }),
    (error: unknown) => {
      assert.ok(ProviderError.is(error));
      assert.equal(error.kind, "unavailable");
      assert.equal(error.status, null);
      assert.match(error.message, /could not be reached/);
      assert.doesNotMatch(error.message, /unwell|refused this address/);
      return true;
    },
  );
});

function memoryPayloadStore(): PayloadCacheStore & {
  readonly rows: Map<string, CachedPayload>;
} {
  const rows = new Map<string, CachedPayload>();
  return {
    rows,
    read: (_provider, key) => rows.get(key) ?? null,
    write: (_provider, key, entry) => {
      rows.set(key, entry);
    },
    forget: (_provider, key) => {
      rows.delete(key);
    },
    prune: () => {},
  };
}

test("a stored payload outlives the provider instance that fetched it", async (t) => {
  const fake = await startFakeMusicBrainz(() => ({ json: RELEASE_FIXTURE }));
  t.after(() => fake.close());
  const store = memoryPayloadStore();

  const first = buildProvider(fake.baseUrl, {
    cacheStore: store,
    now: () => FIXED_NOW,
  });
  expectRelease(await first.lookup(subject("release", "release-1")));
  assert.equal(fake.requests.length, 1);
  assert.equal(store.rows.size, 1);

  const restarted = buildProvider(fake.baseUrl, {
    cacheStore: store,
    now: () => FIXED_NOW,
  });
  const cached = expectRelease(await restarted.lookup(subject("release", "release-1")));
  assert.equal(cached.id, "release-1");
  assert.equal(fake.requests.length, 1, "a fresh process reads the stored payload instead of asking again");
});

test("an expired payload stands in while the provider is busy", async (t) => {
  const clock = new FakeClock(FIXED_NOW);
  const fake = await startFakeMusicBrainz(
    (_request, index) =>
      index === 0
        ? { json: RELEASE_FIXTURE }
        : { status: 503, json: { error: "Service Unavailable" } },
    clock,
  );
  t.after(() => fake.close());
  const provider = buildProvider(fake.baseUrl, {
    now: () => clock.now(),
    throttle: { intervalMs: 0, clock },
    cacheTtlMs: 1_000,
    cacheStaleMaxAgeMs: 5_000,
    cacheStore: memoryPayloadStore(),
  });

  const fresh = expectRelease(await provider.lookup(subject("release", "release-1")));
  clock.advance(1_001);

  const stale = expectRelease(await provider.lookup(subject("release", "release-1")));
  assert.equal(fake.requests.length, 2, "the expired entry is only served after the refusal");
  assert.equal(stale.fetchedAt, fresh.fetchedAt, "the stale entity keeps its original fetch time");

  clock.advance(10_000);
  await assert.rejects(provider.lookup(subject("release", "release-1")), (error) => {
    assert.ok(ProviderError.is(error));
    assert.equal(error.kind, "unavailable");
    return true;
  });
});

test("an unparseable payload is forgotten from the persistent store too", async (t) => {
  const fake = await startFakeMusicBrainz(() => ({
    json: { id: "release-broken", title: 42 },
  }));
  t.after(() => fake.close());
  const store = memoryPayloadStore();
  const provider = buildProvider(fake.baseUrl, {
    cacheStore: store,
    now: () => FIXED_NOW,
  });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    await assert.rejects(provider.lookup(subject("release", "release-broken")), (error) => {
      assert.ok(ProviderError.is(error));
      assert.equal(error.kind, "invalid-response");
      return true;
    });
  }
  assert.equal(fake.requests.length, 2, "a bad payload must not be cached on disk either");
  assert.equal(store.rows.size, 0);
});

test("two concurrent lookups of one entity share a single request", async () => {
  let calls = 0;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const provider = buildProvider("https://musicbrainz.test/ws/2", {
    now: () => FIXED_NOW,
    fetch: async () => {
      calls += 1;
      await gate;
      return new Response(JSON.stringify(RELEASE_FIXTURE), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });

  const first = provider.lookup(subject("release", "release-1"));
  const second = provider.lookup(subject("release", "release-1"));
  release();
  const [left, right] = await Promise.all([first, second]);

  assert.equal(calls, 1);
  assert.equal(expectRelease(left).id, "release-1");
  assert.equal(expectRelease(right).id, "release-1");
});

test("a search ranking is reused for its short ttl and never longer", async (t) => {
  const clock = new FakeClock(FIXED_NOW);
  const fake = await startFakeMusicBrainz(
    () => ({ json: { count: 0, "release-groups": [] } }),
    clock,
  );
  t.after(() => fake.close());
  const provider = buildProvider(fake.baseUrl, {
    now: () => clock.now(),
    cacheTtlMs: 60_000,
    searchCacheTtlMs: 30_000,
  });

  await provider.search("release-group", { title: "Kid A" });
  await provider.search("release-group", { title: "Kid A" });
  assert.equal(fake.requests.length, 1);

  clock.advance(30_001);
  await provider.search("release-group", { title: "Kid A" });
  assert.equal(fake.requests.length, 2, "an expired ranking is asked again");

  const uncached = buildProvider(fake.baseUrl, {
    now: () => clock.now(),
    searchCacheTtlMs: 0,
  });
  await uncached.search("release-group", { title: "Kid A" });
  await uncached.search("release-group", { title: "Kid A" });
  assert.equal(fake.requests.length, 4);
});
