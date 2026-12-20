/**
 * The metadata dependency resolver: settings first, environment as fallback.
 *
 * The transport is a fake and the settings reader is injected, so nothing here
 * touches the network or a database. What is pinned is the precedence an
 * operator expects (`lookups.*` outranks `FREEBOOTARR_*`), the derived default
 * that keeps MusicBrainz available on a fresh install, the reason wording that
 * names the setting before the variable, and the cache: one provider per
 * credential signature, so its serial throttle and payload cache survive an
 * unchanged request but a newly pasted key takes effect immediately.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { PayloadCacheStore } from "@freebootarr/core";
import type { LookupSettings } from "../src/metadata-deps.js";
import type { MetadataDeps } from "../src/metadata.js";

const CONTACT = "https://example.test/contact";
const STORED_TMDB_KEY = "stored-tmdb-key";
const ENV_TMDB_KEY = "env-tmdb-key";

const NO_LOOKUPS: LookupSettings = Object.freeze({
  tmdbApiKey: "",
  acoustidApiKey: "",
});

/** An injected reader: settings as the store would hold them, blanks included. */
function lookups(overrides: Partial<LookupSettings> = {}): () => LookupSettings {
  return () => ({ ...NO_LOOKUPS, ...overrides });
}

interface FetchCall {
  readonly url: string;
  readonly userAgent: string;
}

const ARTIST_SEARCH = {
  created: "2026-12-04T00:00:00.000Z",
  count: 1,
  offset: 0,
  artists: [
    {
      id: "9c9f1380-2516-4fc9-a3e6-f9f61941d090",
      name: "Björk",
      "sort-name": "Björk",
      score: 100,
      country: "IS",
    },
  ],
};

const ARTIST_ENTITY = {
  id: "9c9f1380-2516-4fc9-a3e6-f9f61941d090",
  name: "Björk",
  "sort-name": "Björk",
  type: "Person",
  country: "IS",
};

// A search answer with no rows is enough to prove which key travelled; the
// candidate mapping is the adapter's own test.
const TMDB_SEARCH = { page: 1, results: [], total_pages: 0, total_results: 0 };

function respond(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function fetchInput(input: Parameters<typeof fetch>[0]): string {
  return typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
}

function fakeFetch(payload: unknown, calls: FetchCall[]): typeof fetch {
  return async (input, init) => {
    calls.push({
      url: fetchInput(input),
      userAgent: new Headers(init?.headers).get("user-agent") ?? "",
    });
    return respond(payload);
  };
}

/** Each host gets a payload its adapter can parse, so one fake serves both. */
function routedFetch(calls: FetchCall[]): typeof fetch {
  return async (input, init) => {
    const url = fetchInput(input);
    calls.push({
      url,
      userAgent: new Headers(init?.headers).get("user-agent") ?? "",
    });
    return respond(url.includes("musicbrainz.org") ? ARTIST_SEARCH : TMDB_SEARCH);
  };
}

interface Captured {
  status?: number;
  body?: unknown;
}

function capturedResponse(captured: Captured): ServerResponse {
  return {
    setHeader() {
      return this;
    },
    writeHead(status: number) {
      captured.status = status;
      return this;
    },
    end(body: string) {
      captured.body = JSON.parse(body);
    },
  } as unknown as ServerResponse;
}

interface MetadataBody {
  providers: string[];
  unavailable: { providerId: string; reason: string }[];
}

async function metadataBody(deps: MetadataDeps): Promise<MetadataBody> {
  const { handleMetadata } = await import("../src/metadata.js");
  const captured: Captured = {};
  const url = new URL("http://x/api/metadata");
  const handled = await handleMetadata(
    {} as IncomingMessage,
    capturedResponse(captured),
    url,
    url.pathname,
    "GET",
    deps,
  );
  assert.equal(handled, true);
  assert.equal(captured.status, 200);
  return captured.body as MetadataBody;
}

function apiKeyOf(call: FetchCall | undefined): string | null {
  assert.ok(call, "the provider must have made a request");
  return new URL(call.url).searchParams.get("api_key");
}

test("a stored key wins over the environment; the contact has no stored form", async () => {
  const { createMetadataResolver } = await import("../src/metadata-deps.js");
  const calls: FetchCall[] = [];
  const source = createMetadataResolver({
    env: {
      FREEBOOTARR_CONTACT_URL: "https://env.test/contact",
      FREEBOOTARR_TMDB_API_KEY: ENV_TMDB_KEY,
    },
    readLookups: lookups({ tmdbApiKey: STORED_TMDB_KEY }),
    fetch: routedFetch(calls),
  }).resolve();

  const music = source.providers.get("musicbrainz");
  assert.ok(music, "MusicBrainz must be in the map");
  await music.search("artist", { title: "Björk" });
  // No stored contact exists; the environment is the one override a fork has.
  assert.equal(calls[0]?.userAgent, "Freebootarr/0.1 ( https://env.test/contact )");

  const tmdb = source.providers.get("tmdb");
  assert.ok(tmdb, "TMDb must be in the map");
  await tmdb.search("movie", { title: "Alien" });
  assert.equal(apiKeyOf(calls[1]), STORED_TMDB_KEY);
});

test("an environment-only credential still works when no setting is stored", async () => {
  const { createMetadataResolver } = await import("../src/metadata-deps.js");
  const calls: FetchCall[] = [];
  const source = createMetadataResolver({
    env: { FREEBOOTARR_CONTACT_URL: CONTACT, FREEBOOTARR_TMDB_API_KEY: ENV_TMDB_KEY },
    readLookups: lookups(),
    fetch: routedFetch(calls),
  }).resolve();

  assert.deepEqual([...source.providers.keys()].sort(), ["musicbrainz", "tmdb"]);
  assert.deepEqual(source.unavailable, []);

  const music = source.providers.get("musicbrainz");
  assert.ok(music);
  await music.search("artist", { title: "Björk" });
  assert.equal(calls[0]?.userAgent, `Freebootarr/0.1 ( ${CONTACT} )`);

  const tmdb = source.providers.get("tmdb");
  assert.ok(tmdb);
  await tmdb.search("movie", { title: "Alien" });
  assert.equal(apiKeyOf(calls[1]), ENV_TMDB_KEY);
});

test("a blank setting falls through to the environment variable", async () => {
  const { createMetadataResolver } = await import("../src/metadata-deps.js");
  const calls: FetchCall[] = [];
  const source = createMetadataResolver({
    env: { FREEBOOTARR_CONTACT_URL: CONTACT, FREEBOOTARR_TMDB_API_KEY: ENV_TMDB_KEY },
    readLookups: lookups({ tmdbApiKey: "  " }),
    fetch: routedFetch(calls),
  }).resolve();

  assert.deepEqual([...source.providers.keys()].sort(), ["musicbrainz", "tmdb"]);

  const music = source.providers.get("musicbrainz");
  assert.ok(music);
  await music.search("artist", { title: "Björk" });
  assert.equal(calls[0]?.userAgent, `Freebootarr/0.1 ( ${CONTACT} )`);

  const tmdb = source.providers.get("tmdb");
  assert.ok(tmdb);
  await tmdb.search("movie", { title: "Alien" });
  assert.equal(apiKeyOf(calls[1]), ENV_TMDB_KEY);
});

test("no environment contact yields the project's own address", async () => {
  const { createMetadataResolver, DEFAULT_MUSICBRAINZ_CONTACT } = await import(
    "../src/metadata-deps.js"
  );
  const calls: FetchCall[] = [];
  const source = createMetadataResolver({
    env: {},
    readLookups: lookups(),
    fetch: fakeFetch(ARTIST_SEARCH, calls),
  }).resolve();

  assert.equal(DEFAULT_MUSICBRAINZ_CONTACT, "https://github.com/deployHuman/Freebootarr");
  assert.deepEqual([...source.providers.keys()], ["musicbrainz"]);
  assert.equal(
    source.unavailable.some((entry) => entry.providerId === "musicbrainz"),
    false,
    "the default contact keeps MusicBrainz available on a fresh install",
  );

  const music = source.providers.get("musicbrainz");
  assert.ok(music);
  await music.search("artist", { title: "Björk" });
  assert.equal(
    calls[0]?.userAgent,
    `Freebootarr/0.1 ( ${DEFAULT_MUSICBRAINZ_CONTACT} )`,
  );
});

test("a blank TMDb key names the setting before the environment fallback", async () => {
  const { createMetadataResolver } = await import("../src/metadata-deps.js");
  const source = createMetadataResolver({
    env: { FREEBOOTARR_ACOUSTID_API_KEY: "acoustid-secret" },
    readLookups: lookups(),
  }).resolve();

  const tmdb = source.unavailable.find((entry) => entry.providerId === "tmdb");
  assert.ok(tmdb, "TMDb must be reported as unavailable");
  assert.match(tmdb.reason, /lookups\.tmdb_api_key/);
  assert.match(tmdb.reason, /FREEBOOTARR_TMDB_API_KEY/);
  assert.ok(
    tmdb.reason.indexOf("lookups.tmdb_api_key") <
      tmdb.reason.indexOf("FREEBOOTARR_TMDB_API_KEY"),
    "the setting must be named before the environment variable",
  );
  assert.doesNotMatch(tmdb.reason, /acoustid-secret/, "a reason never echoes a credential");
});

test("a configured key never appears in an unavailable reason", async () => {
  const { createMetadataResolver } = await import("../src/metadata-deps.js");
  const source = createMetadataResolver({
    env: {},
    readLookups: lookups({ tmdbApiKey: STORED_TMDB_KEY }),
  }).resolve();

  assert.doesNotMatch(JSON.stringify(source.unavailable), new RegExp(STORED_TMDB_KEY));
});

test("an unchanged credential signature returns the same provider instance", async () => {
  const { createMetadataResolver } = await import("../src/metadata-deps.js");
  const calls: FetchCall[] = [];
  const resolver = createMetadataResolver({
    env: {},
    readLookups: lookups(),
    fetch: fakeFetch(ARTIST_ENTITY, calls),
  });

  const provider = resolver.resolve().providers.get("musicbrainz");
  const again = resolver.resolve().providers.get("musicbrainz");
  assert.ok(provider);
  assert.equal(again, provider, "a second resolve must not rebuild the adapter");

  // A lookup is cached by the provider; a fresh provider per call would fetch
  // twice and, worse, start a new serial throttle each time.
  const subject = {
    provider: "musicbrainz",
    kind: "artist" as const,
    providerId: "9c9f1380-2516-4fc9-a3e6-f9f61941d090",
  };
  await provider.lookup(subject);
  await provider.lookup(subject);
  assert.equal(calls.length, 1, "the second lookup must be served from the provider's cache");
});

test("a changed TMDb key rebuilds the provider and is used by the next lookup", async () => {
  const { createMetadataResolver } = await import("../src/metadata-deps.js");
  let stored: LookupSettings = { ...NO_LOOKUPS, tmdbApiKey: "first-key" };
  const calls: FetchCall[] = [];
  const resolver = createMetadataResolver({
    env: {},
    readLookups: () => stored,
    fetch: fakeFetch(TMDB_SEARCH, calls),
  });

  const before = resolver.resolve().providers.get("tmdb");
  assert.ok(before);

  stored = { ...stored, tmdbApiKey: "second-key" };
  const after = resolver.resolve().providers.get("tmdb");
  assert.ok(after);
  assert.notEqual(after, before, "a changed credential must rebuild the adapter");

  await after.search("movie", { title: "Alien" });
  assert.equal(apiKeyOf(calls[0]), "second-key");
});

test("/api/metadata reports a credential saved after startup without a restart", async () => {
  const { createMetadataResolver, liveMetadataSource } = await import("../src/metadata-deps.js");
  let stored: LookupSettings = { ...NO_LOOKUPS };
  const resolver = createMetadataResolver({
    env: {},
    readLookups: () => stored,
    fetch: fakeFetch(ARTIST_SEARCH, []),
  });
  // The shape `defaultMetadataDeps()` returns: fields read the resolver on access.
  const deps: MetadataDeps = liveMetadataSource(resolver);

  const first = await metadataBody(deps);
  assert.deepEqual(first.providers, ["musicbrainz"]);
  assert.equal(
    first.unavailable.some((entry) => entry.providerId === "tmdb"),
    true,
  );
  assert.ok(!first.providers.includes("tmdb"));

  stored = { ...stored, tmdbApiKey: STORED_TMDB_KEY };
  const second = await metadataBody(deps);
  assert.deepEqual([...second.providers].sort(), ["musicbrainz", "tmdb"]);
  assert.equal(
    second.unavailable.some((entry) => entry.providerId === "tmdb"),
    false,
  );

  stored = { ...stored, tmdbApiKey: "" };
  const cleared = await metadataBody(deps);
  assert.equal(cleared.providers.includes("tmdb"), false);
});

test("the routes' default dependencies expose live fields, not a snapshot", async () => {
  const { defaultMetadataDeps } = await import("../src/metadata.js");
  const deps = defaultMetadataDeps();

  // Reading them would open the settings store; the descriptor alone proves the
  // default object delegates instead of capturing the provider map at startup.
  assert.equal(typeof Object.getOwnPropertyDescriptor(deps, "providers")?.get, "function");
  assert.equal(typeof Object.getOwnPropertyDescriptor(deps, "unavailable")?.get, "function");
});

test("/api/metadata names TMDb's setting when only MusicBrainz is configured", async () => {
  const { createMetadataResolver } = await import("../src/metadata-deps.js");
  const deps = createMetadataResolver({
    env: {},
    readLookups: lookups(),
    fetch: fakeFetch(ARTIST_SEARCH, []),
  }).resolve();

  const body = await metadataBody(deps);
  assert.deepEqual(body.providers, ["musicbrainz"]);
  const tmdb = body.unavailable.find((entry) => entry.providerId === "tmdb");
  assert.ok(tmdb);
  assert.match(tmdb.reason, /lookups\.tmdb_api_key/);
  assert.ok(
    tmdb.reason.indexOf("lookups.tmdb_api_key") <
      tmdb.reason.indexOf("FREEBOOTARR_TMDB_API_KEY"),
  );
});

test("a lookup against an absent provider is a 503 that repeats the reason", async () => {
  const { handleMetadata } = await import("../src/metadata.js");
  const { createMetadataResolver } = await import("../src/metadata-deps.js");
  const deps = createMetadataResolver({
    env: {},
    readLookups: lookups(),
  }).resolve();
  const url = new URL("http://x/api/metadata/tmdb/entity?kind=movie&id=550");

  await assert.rejects(
    () =>
      handleMetadata(
        {} as IncomingMessage,
        capturedResponse({}),
        url,
        url.pathname,
        "GET",
        deps,
      ),
    (error: unknown) => {
      assert.equal((error as { status?: number }).status, 503);
      assert.match((error as Error).message, /lookups\.tmdb_api_key/);
      return true;
    },
  );
});

test("a provider refusal is its own status, not an internal error", async () => {
  const { handleMetadata } = await import("../src/metadata.js");
  const { ProviderError } = await import("@freebootarr/core");
  const refused = new ProviderError("unavailable", "MusicBrainz could not be reached");
  const provider = {
    id: "musicbrainz",
    async search() {
      throw refused;
    },
    async lookup() {
      throw new ProviderError("missing", "MusicBrainz has no release c0ffee00");
    },
    async aliases() {
      return [];
    },
  };
  const deps = { providers: new Map([["musicbrainz", provider]]) };

  const searchUrl = new URL(
    "http://x/api/metadata/musicbrainz/search?kind=artist&title=Bjork",
  );
  await assert.rejects(
    () =>
      handleMetadata(
        {} as IncomingMessage,
        capturedResponse({}),
        searchUrl,
        searchUrl.pathname,
        "GET",
        deps,
      ),
    (error: unknown) => {
      assert.equal((error as { status?: number }).status, 503);
      assert.match((error as Error).message, /could not be reached/);
      return true;
    },
  );

  const entityUrl = new URL(
    "http://x/api/metadata/musicbrainz/entity?kind=release&id=c0ffee00",
  );
  await assert.rejects(
    () =>
      handleMetadata(
        {} as IncomingMessage,
        capturedResponse({}),
        entityUrl,
        entityUrl.pathname,
        "GET",
        deps,
      ),
    (error: unknown) => {
      assert.equal((error as { status?: number }).status, 404);
      assert.match((error as Error).message, /has no release/);
      return true;
    },
  );
});

test("a stored v4 read token builds a bearer provider, not a query-key one", async () => {
  const { createMetadataResolver } = await import("../src/metadata-deps.js");
  const token =
    "eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJ0ZXN0In0.c2lnbmF0dXJl";
  const seen: { url: string; authorization: string | null; apiKey: string | null }[] = [];
  const source = createMetadataResolver({
    env: {},
    readLookups: lookups({ tmdbApiKey: token }),
    fetch: (async (input, init) => {
      const url = fetchInput(input);
      seen.push({
        url,
        authorization: new Headers(init?.headers).get("authorization"),
        apiKey: new URL(url).searchParams.get("api_key"),
      });
      return respond(TMDB_SEARCH);
    }),
  }).resolve();

  const tmdb = source.providers.get("tmdb");
  assert.ok(tmdb);
  await tmdb.search("movie", { title: "Alien" });

  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.authorization, `Bearer ${token}`);
  assert.equal(seen[0]?.apiKey, null, "the token must not ride in the URL");
});

test("a Fanart.tv key resolves to the artwork client with stored precedence", async () => {
  const { createMetadataResolver } = await import("../src/metadata-deps.js");
  const calls: FetchCall[] = [];
  const source = createMetadataResolver({
    env: { FREEBOOTARR_FANARTTV_API_KEY: "env-fanart-key" },
    readLookups: lookups({ fanarttvApiKey: "stored-fanart-key" }),
    fetch: fakeFetch({}, calls),
  }).resolve();
  assert.ok(source.fanarttv, "Fanart.tv must be built when a key exists");
  await source.fanarttv.movie("603");
  assert.equal(apiKeyOf(calls[0]), "stored-fanart-key");
  assert.match(calls[0]?.url ?? "", /\/v3\.2\/movies\/603/);
});

test("a candidate lookup key can be probed without being saved", async () => {
  const { createMetadataResolver } = await import("../src/metadata-deps.js");
  const calls: FetchCall[] = [];
  const source = createMetadataResolver({
    env: {},
    readLookups: lookups({}),
    fetch: (async (input, init) => {
      calls.push({
        url: fetchInput(input),
        userAgent: new Headers(init?.headers).get("user-agent") ?? "",
      });
      return new Response(JSON.stringify({ error: "Invalid API key" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    }),
  }).resolve();
  const result = await source.probeKey("fanarttv", "candidate-fanart-key");
  assert.equal(result.status, 401);
  assert.match(result.reason ?? "", /Fanart\.tv rejected the configured API key/);
  assert.equal(apiKeyOf(calls[0]), "candidate-fanart-key");
  assert.equal(JSON.stringify(result).includes("candidate-fanart-key"), false);
});

test("a MusicBrainz base URL setting sends lookups to that host and rebuilds on change", async () => {
  const { createMetadataResolver } = await import("../src/metadata-deps.js");
  const calls: FetchCall[] = [];
  let stored: LookupSettings = { ...NO_LOOKUPS, musicbrainzBaseUrl: "https://mirror.test/ws/2" };
  const resolver = createMetadataResolver({
    env: { FREEBOOTARR_CONTACT_URL: CONTACT },
    readLookups: () => stored,
    fetch: fakeFetch(ARTIST_SEARCH, calls),
  });

  const before = resolver.resolve().providers.get("musicbrainz");
  assert.ok(before);
  await before.search("artist", { title: "Björk" });
  assert.match(calls[0]?.url ?? "", /^https:\/\/mirror\.test\/ws\/2\/artist\?/);

  stored = { ...stored, musicbrainzBaseUrl: "https://other.test/ws/2" };
  const after = resolver.resolve().providers.get("musicbrainz");
  assert.ok(after);
  assert.notEqual(after, before, "a changed address must rebuild the provider");
  await after.search("artist", { title: "Björk" });
  assert.match(calls[1]?.url ?? "", /^https:\/\/other\.test\/ws\/2\/artist\?/);
});

test("the MusicBrainz base URL falls back to the environment when the setting is blank", async () => {
  const { createMetadataResolver, MUSICBRAINZ_BASE_URL_ENV } = await import(
    "../src/metadata-deps.js"
  );
  const calls: FetchCall[] = [];
  const source = createMetadataResolver({
    env: {
      FREEBOOTARR_CONTACT_URL: CONTACT,
      [MUSICBRAINZ_BASE_URL_ENV]: "https://env-mirror.test/ws/2",
    },
    readLookups: lookups(),
    fetch: fakeFetch(ARTIST_SEARCH, calls),
  }).resolve();

  const music = source.providers.get("musicbrainz");
  assert.ok(music);
  await music.search("artist", { title: "Björk" });
  assert.match(calls[0]?.url ?? "", /^https:\/\/env-mirror\.test\/ws\/2\/artist\?/);
});

test("an invalid MusicBrainz base URL leaves the provider unavailable with the reason", async () => {
  const { createMetadataResolver } = await import("../src/metadata-deps.js");
  const source = createMetadataResolver({
    env: { FREEBOOTARR_CONTACT_URL: CONTACT },
    readLookups: lookups({ musicbrainzBaseUrl: "not a url" }),
  }).resolve();

  assert.equal(source.providers.has("musicbrainz"), false);
  const entry = source.unavailable.find((item) => item.providerId === "musicbrainz");
  assert.ok(entry);
  assert.match(entry.reason, /baseUrl/);
});

test("a supplied payload cache store receives what the MusicBrainz provider fetches", async () => {
  const { createMetadataResolver } = await import("../src/metadata-deps.js");
  let writes = 0;
  const store: PayloadCacheStore = {
    read: () => null,
    write: () => {
      writes += 1;
    },
    forget: () => {},
    prune: () => {},
  };
  const source = createMetadataResolver({
    env: { FREEBOOTARR_CONTACT_URL: CONTACT },
    readLookups: lookups(),
    fetch: fakeFetch(ARTIST_SEARCH, []),
    cacheStore: store,
  }).resolve();
  const music = source.providers.get("musicbrainz");
  assert.ok(music);
  await music.search("artist", { title: "Björk" });
  assert.equal(writes, 1, "the provider must write the fetched payload through the supplied store");
});
