import { test } from "node:test";
import assert from "node:assert/strict";

import type { Logger } from "../src/logs/logger.js";
import {
  checkProvider,
  MusicBrainzProvider,
  ProviderError,
  TmdbProvider,
  TMDB_PROVIDER_ID,
  isTmdbReadAccessToken,
  type ProviderCandidate,
  type ProviderEntity,
  type SubjectKind,
  type TmdbFetchLike,
  type TmdbOptions,
} from "../src/metadata/index.js";

const API_KEY = "test-api-key-0123456789";
const FIXED_NOW = Date.UTC(2026, 11, 4, 19, 0, 0);

interface FakeReply {
  readonly status?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly json?: unknown;
  readonly text?: string;
  /** A transport failure rather than an HTTP answer. */
  readonly throws?: Error;
}

type FakeHandler = (url: URL, index: number) => FakeReply;

interface FakeTransport {
  readonly fetch: TmdbFetchLike;
  readonly requests: readonly URL[];
}

function fakeTransport(handler: FakeHandler): FakeTransport {
  const requests: URL[] = [];
  const implementation = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    requests.push(url);
    const reply = handler(url, requests.length - 1);
    if (reply.throws !== undefined) throw reply.throws;
    return new Response(reply.text ?? JSON.stringify(reply.json ?? {}), {
      status: reply.status ?? 200,
      headers: { "content-type": "application/json", ...reply.headers },
    });
  };
  return { fetch: implementation, requests };
}

class FakeClock {
  private current: number;

  constructor(start: number) {
    this.current = start;
  }

  now(): number {
    return this.current;
  }

  advance(ms: number): void {
    this.current += ms;
  }
}

function quietLogger(): Logger {
  const logger: Logger = {
    module: "test",
    trace: () => undefined,
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
    fatal: () => undefined,
    child: () => logger,
    logError: () => undefined,
  };
  return logger;
}

function buildProvider(fetch: TmdbFetchLike, overrides: Partial<TmdbOptions> = {}): TmdbProvider {
  return new TmdbProvider({
    apiKey: API_KEY,
    fetch,
    requestIntervalMs: 0,
    now: () => FIXED_NOW,
    logger: quietLogger(),
    ...overrides,
  });
}

function subject(kind: SubjectKind, providerId: string) {
  return { provider: TMDB_PROVIDER_ID, providerId, kind } as const;
}

const MATRIX = {
  id: 603,
  imdb_id: "tt0133093",
  title: "The Matrix",
  original_title: "The Matrix",
  release_date: "1999-03-31",
  overview: "A hacker learns the truth.",
  runtime: 136,
  status: "Released",
};

const THRONES = {
  id: 1399,
  name: "Game of Thrones",
  original_name: "Game of Thrones",
  first_air_date: "2011-04-17",
  overview: "Noble families vie for control.",
  number_of_seasons: 8,
};

function expectMovie(entity: ProviderEntity): Extract<ProviderEntity, { kind: "movie" }> {
  if (entity.kind !== "movie") assert.fail(`expected a movie entity, got ${entity.kind}`);
  return entity;
}

function expectSeries(entity: ProviderEntity): Extract<ProviderEntity, { kind: "series" }> {
  if (entity.kind !== "series") assert.fail(`expected a series entity, got ${entity.kind}`);
  return entity;
}

test("a movie search maps TMDB fields and sends the documented query", async () => {
  const transport = fakeTransport(() => ({
    json: {
      page: 1,
      results: [
        {
          id: 603,
          title: "The Matrix",
          original_title: "The Matrix",
          release_date: "1999-03-31",
          vote_average: 8.2,
        },
      ],
      total_pages: 1,
      total_results: 1,
    },
  }));
  const provider = buildProvider(transport.fetch);

  const candidates = await provider.search("movie", { title: "The Matrix", limit: 5 });

  const request = transport.requests[0];
  assert.ok(request);
  assert.equal(request.origin, "https://api.themoviedb.org");
  assert.equal(request.pathname, "/3/search/movie");
  assert.equal(request.searchParams.get("query"), "The Matrix");
  assert.equal(request.searchParams.get("language"), "en-US");
  assert.equal(request.searchParams.get("page"), "1");
  assert.equal(request.searchParams.get("api_key"), API_KEY);

  assert.equal(candidates.length, 1);
  const candidate = candidates[0] as ProviderCandidate;
  assert.equal(candidate.provider, "tmdb");
  assert.equal(candidate.providerId, "603");
  assert.equal(candidate.kind, "movie");
  assert.equal(candidate.name, "The Matrix");
  assert.equal(candidate.sortName, "The Matrix");
  assert.equal(candidate.disambiguation, null);
  assert.equal(candidate.score, null);
  assert.equal(candidate.confidence, null);
  assert.equal(candidate.artist, null);
  assert.deepEqual(candidate.date, { value: "1999-03-31", precision: "day" });
  assert.equal(candidate.primaryType, "movie");
  assert.deepEqual(candidate.secondaryTypes, []);
  // The key authenticates the request; it is never part of an answer.
  assert.ok(!JSON.stringify(candidates).includes(API_KEY));
});

test("a series search uses /search/tv and the series field names", async () => {
  const transport = fakeTransport(() => ({
    json: {
      results: [
        {
          id: 1399,
          name: "Game of Thrones",
          original_name: "A Song of Ice and Fire",
          first_air_date: "2011-04-17",
        },
      ],
    },
  }));
  const provider = buildProvider(transport.fetch);

  const candidates = await provider.search("series", { artist: "Game of Thrones" });

  const request = transport.requests[0];
  assert.ok(request);
  assert.equal(request.pathname, "/3/search/tv");
  assert.equal(request.searchParams.get("query"), "Game of Thrones");
  assert.equal(request.searchParams.get("api_key"), API_KEY);

  const candidate = candidates[0] as ProviderCandidate;
  assert.equal(candidate.kind, "series");
  assert.equal(candidate.name, "Game of Thrones");
  assert.equal(candidate.sortName, "A Song of Ice and Fire");
  assert.equal(candidate.disambiguation, "A Song of Ice and Fire");
  assert.deepEqual(candidate.date, { value: "2011-04-17", precision: "day" });
  assert.equal(candidate.primaryType, "tv");
  assert.equal(candidate.score, null);
});

test("a movie lookup keeps the payload and maps the date", async () => {
  const transport = fakeTransport(() => ({ json: MATRIX }));
  const provider = buildProvider(transport.fetch);

  const entity = expectMovie(await provider.lookup(subject("movie", "603")));

  const request = transport.requests[0];
  assert.ok(request);
  assert.equal(request.pathname, "/3/movie/603");
  assert.equal(request.searchParams.get("language"), "en-US");
  assert.equal(request.searchParams.get("api_key"), API_KEY);

  assert.equal(entity.provider, "tmdb");
  assert.equal(entity.id, "603");
  assert.equal(entity.kind, "movie");
  assert.equal(entity.name, "The Matrix");
  assert.equal(entity.title, "The Matrix");
  assert.equal(entity.sortName, "The Matrix");
  assert.equal(entity.disambiguation, null);
  assert.deepEqual(entity.providerIds, { tmdb: "603" });
  assert.equal(entity.fetchedAt, new Date(FIXED_NOW).toISOString());
  assert.deepEqual(entity.date, { value: "1999-03-31", precision: "day" });
  assert.equal(entity.primaryType, "movie");
  assert.deepEqual(entity.credits, []);
  assert.deepEqual(entity.raw, MATRIX);
  assert.ok(!JSON.stringify(entity).includes(API_KEY));

  // A supported include travels as append_to_response; nothing is mapped from
  // it yet, so it is a different cache key over the same entity shape.
  const withCredits = expectMovie(await provider.lookup(subject("movie", "603"), ["credits"]));
  assert.equal(withCredits.id, "603");
  assert.equal(transport.requests.length, 2);
  assert.equal(transport.requests[1]?.searchParams.get("append_to_response"), "credits");
});

test("a series lookup uses /tv and the first air date", async () => {
  const transport = fakeTransport(() => ({ json: THRONES }));
  const provider = buildProvider(transport.fetch);

  const entity = expectSeries(await provider.lookup(subject("series", "1399")));

  assert.equal(transport.requests[0]?.pathname, "/3/tv/1399");
  assert.equal(entity.id, "1399");
  assert.equal(entity.name, "Game of Thrones");
  assert.deepEqual(entity.date, { value: "2011-04-17", precision: "day" });
  assert.equal(entity.primaryType, "tv");
  assert.deepEqual(entity.raw, THRONES);
});

test("a 404 is a missing fact, not a crash", async () => {
  const transport = fakeTransport(() => ({ status: 404, json: { status_code: 34 } }));
  const provider = buildProvider(transport.fetch);

  await assert.rejects(
    () => provider.lookup(subject("movie", "404404")),
    (error: unknown) => {
      assert.ok(ProviderError.is(error));
      assert.equal(error.kind, "missing");
      assert.equal(error.status, 404);
      assert.ok(!error.message.includes(API_KEY));
      return true;
    },
  );
});

test("a 5xx is unavailable, distinct from a missing id", async () => {
  const transport = fakeTransport(() => ({ status: 500, text: "oops" }));
  const provider = buildProvider(transport.fetch);

  await assert.rejects(
    () => provider.lookup(subject("movie", "603")),
    (error: unknown) => {
      assert.ok(ProviderError.is(error));
      assert.equal(error.kind, "unavailable");
      assert.equal(error.status, 500);
      return true;
    },
  );
});

test("a network failure is unavailable", async () => {
  const transport = fakeTransport(() => ({ throws: new TypeError("fetch failed") }));
  const provider = buildProvider(transport.fetch);

  await assert.rejects(
    () => provider.lookup(subject("series", "1399")),
    (error: unknown) => {
      assert.ok(ProviderError.is(error));
      assert.equal(error.kind, "unavailable");
      assert.equal(error.status, null);
      return true;
    },
  );
});

test("a 429 is rate-limited and keeps the provider's Retry-After", async () => {
  const transport = fakeTransport(() => ({
    status: 429,
    headers: { "retry-after": "2" },
    json: { status_message: "Your request count is over the allowed limit." },
  }));
  const provider = buildProvider(transport.fetch);

  await assert.rejects(
    () => provider.search("movie", { title: "The Matrix" }),
    (error: unknown) => {
      assert.ok(ProviderError.is(error));
      assert.equal(error.kind, "rate-limited");
      assert.equal(error.status, 429);
      assert.equal(error.retryAfterMs, 2_000);
      return true;
    },
  );
});

test("a 401 and a 403 are auth failures", async () => {
  for (const status of [401, 403]) {
    const transport = fakeTransport(() => ({ status, json: { status_code: 7 } }));
    const provider = buildProvider(transport.fetch);
    await assert.rejects(
      () => provider.lookup(subject("movie", "603")),
      (error: unknown) => {
        assert.ok(ProviderError.is(error));
        assert.equal(error.kind, "auth");
        assert.equal(error.status, status);
        assert.ok(!error.message.includes(API_KEY));
        return true;
      },
    );
  }
});

test("a blank credential is refused at construction", () => {
  assert.throws(() => new TmdbProvider({ apiKey: "" }), /credential is required/);
  assert.throws(() => new TmdbProvider({ apiKey: "   " }), /credential is required/);
  assert.throws(
    () => new TmdbProvider({ apiKey: undefined as unknown as string }),
    /credential is required/,
  );
  assert.throws(() => new TmdbProvider({ readAccessToken: "  " }), /credential is required/);
});

test("a repeated lookup is one request until the cache ttl expires", async () => {
  const clock = new FakeClock(FIXED_NOW);
  const transport = fakeTransport(() => ({ json: MATRIX }));
  const provider = buildProvider(transport.fetch, {
    now: () => clock.now(),
    cacheTtlMs: 1_000,
  });

  const first = expectMovie(await provider.lookup(subject("movie", "603")));
  const second = expectMovie(await provider.lookup(subject("movie", "603")));
  assert.equal(transport.requests.length, 1);
  assert.equal(second.fetchedAt, first.fetchedAt);

  clock.advance(1_001);
  const third = expectMovie(await provider.lookup(subject("movie", "603")));
  assert.equal(transport.requests.length, 2);
  assert.equal(third.fetchedAt, new Date(FIXED_NOW + 1_001).toISOString());
});

test("a repeated search is one request, because TMDB does not rank its hits", async () => {
  const transport = fakeTransport(() => ({
    json: { results: [{ id: 603, title: "The Matrix", release_date: "1999-03-31" }] },
  }));
  const provider = buildProvider(transport.fetch);

  await provider.search("movie", { title: "The Matrix" });
  const again = await provider.search("movie", { title: "The Matrix" });
  assert.equal(transport.requests.length, 1);
  assert.equal(again.length, 1);

  // A different term is a different key, and a limit is part of the answer.
  await provider.search("movie", { title: "The Matrix", limit: 1 });
  assert.equal(transport.requests.length, 2);
});

test("music kinds are refused by the TMDB provider with a named error", async () => {
  const transport = fakeTransport(() => ({ json: {} }));
  const provider = buildProvider(transport.fetch);

  for (const kind of ["artist", "release-group", "release", "recording", "work"] as const) {
    await assert.rejects(
      () => provider.lookup(subject(kind, "603")),
      (error: unknown) => {
        assert.ok(ProviderError.is(error));
        assert.equal(error.kind, "unsupported");
        assert.match(error.message, /TMDB does not serve/);
        return true;
      },
    );
    await assert.rejects(
      () => provider.search(kind, { title: "Whatever" }),
      (error: unknown) => {
        assert.ok(ProviderError.is(error));
        assert.equal(error.kind, "unsupported");
        return true;
      },
    );
    await assert.rejects(
      () => provider.aliases(kind, "603"),
      (error: unknown) => {
        assert.ok(ProviderError.is(error));
        assert.equal(error.kind, "unsupported");
        return true;
      },
    );
  }

  assert.equal(transport.requests.length, 0);
});

test("an unsupported include is refused before a request", async () => {
  const transport = fakeTransport(() => ({ json: MATRIX }));
  const provider = buildProvider(transport.fetch);

  await assert.rejects(
    () => provider.lookup(subject("movie", "603"), ["aliases"]),
    /does not model the include "aliases"/,
  );
  assert.equal(transport.requests.length, 0);
});

test("a malformed payload is invalid-response, never a half-filled entity", async () => {
  const transport = fakeTransport(() => ({ json: { id: 603 } }));
  const provider = buildProvider(transport.fetch);

  await assert.rejects(
    () => provider.lookup(subject("movie", "603")),
    (error: unknown) => {
      assert.ok(ProviderError.is(error));
      assert.equal(error.kind, "invalid-response");
      return true;
    },
  );
});

test("TMDB aliases are an empty list, because it has no alias concept", async () => {
  const transport = fakeTransport(() => ({ json: MATRIX }));
  const provider = buildProvider(transport.fetch);

  assert.deepEqual(await provider.aliases("movie", "603"), []);
  assert.equal(transport.requests.length, 0);
});

test("MusicBrainz refuses a screen kind instead of answering not found", async () => {
  const provider = new MusicBrainzProvider({
    userAgent: "Freebootarr-test/0.1",
    throttle: { intervalMs: 0 },
  });

  for (const kind of ["movie", "series"] as const) {
    await assert.rejects(
      () => provider.lookup({ provider: "musicbrainz", providerId: "603", kind }),
      (error: unknown) => {
        assert.ok(ProviderError.is(error));
        assert.equal(error.kind, "unsupported");
        assert.match(error.message, /MusicBrainz does not serve/);
        return true;
      },
    );
    await assert.rejects(
      () => provider.search(kind, { title: "The Matrix" }),
      (error: unknown) => {
        assert.ok(ProviderError.is(error));
        assert.equal(error.kind, "unsupported");
        return true;
      },
    );
    await assert.rejects(
      () => provider.aliases(kind, "603"),
      (error: unknown) => {
        assert.ok(ProviderError.is(error));
        assert.equal(error.kind, "unsupported");
        return true;
      },
    );
  }
});

test("TMDB satisfies checkProvider for its own kinds", async () => {
  const transport = fakeTransport((url) =>
    url.pathname.startsWith("/3/search/") ? { json: { results: [] } } : { status: 404 },
  );
  const provider = buildProvider(transport.fetch);

  const violations = await checkProvider(provider, {
    missingId: "999999999",
    kinds: ["movie", "series"],
    aliasKind: "movie",
    searchKind: "movie",
    searchQuery: { title: "The Matrix", limit: 1 },
  });

  assert.deepEqual(violations, []);
});

test("probe answers for the key alone and never repeats it", async () => {
  const transport = fakeTransport((url) =>
    url.pathname.endsWith("/configuration") ? { json: { images: {} } } : { status: 404 },
  );
  const provider = buildProvider(transport.fetch);

  const result = await provider.probe();

  assert.deepEqual(result, { status: 200, reason: null });
  assert.equal(transport.requests.length, 1, "one call, no id needed");
  assert.ok(transport.requests[0]?.pathname.endsWith("/configuration"));
  assert.equal(transport.requests[0]?.searchParams.get("api_key"), API_KEY);
});

test("a probe refusal carries the status and a reason, never the key", async () => {
  const transport = fakeTransport(() => ({ status: 401, json: { status_message: "Invalid API key" } }));
  const provider = buildProvider(transport.fetch);

  const result = await provider.probe();

  assert.equal(result.status, 401);
  assert.ok(result.reason !== null);
  assert.match(result.reason ?? "", /TMDB refused/);
  assert.equal((result.reason ?? "").includes(API_KEY), false, "the reason must not echo the key");
});

test("a probe bypasses the payload cache, so a replaced key is tested now", async () => {
  let calls = 0;
  const transport = fakeTransport(() => {
    calls += 1;
    return { json: { images: {} } };
  });
  const provider = buildProvider(transport.fetch);

  await provider.probe();
  await provider.probe();

  assert.equal(calls, 2, "a cached answer would not prove the current key");
});

const READ_TOKEN =
  "eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJ0ZXN0Iiwic2NvcGVzIjpbImFwaV9yZWFkIl19.c2lnbmF0dXJl";

test("a v4 read token travels as a bearer header, never as a query parameter", async () => {
  const seen: { url: URL; authorization: string | null }[] = [];
  const provider = new TmdbProvider({
    readAccessToken: READ_TOKEN,
    requestIntervalMs: 0,
    cacheTtlMs: 0,
    now: () => FIXED_NOW,
    logger: quietLogger(),
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      seen.push({
        url,
        authorization: new Headers(init?.headers).get("authorization"),
      });
      return new Response(JSON.stringify({ result: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  });

  const verdict = await provider.probe();

  assert.deepEqual(verdict, { status: 200, reason: null });
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.authorization, `Bearer ${READ_TOKEN}`);
  assert.equal(seen[0]?.url.searchParams.get("api_key"), null, "a token never reaches the URL");
});

test("the credential shape decides a read token, and exactly one credential is required", () => {
  assert.equal(isTmdbReadAccessToken(READ_TOKEN), true);
  assert.equal(isTmdbReadAccessToken("0123456789abcdef0123456789abcdef"), false);
  assert.equal(isTmdbReadAccessToken(""), false);

  const build = (options: { apiKey?: string; readAccessToken?: string }) =>
    new TmdbProvider({ ...options, requestIntervalMs: 0, logger: quietLogger() });
  assert.throws(() => build({}), /credential is required/);
  assert.throws(
    () => build({ apiKey: "v3-key", readAccessToken: READ_TOKEN }),
    /never both/,
  );
});

test("the TMDB provider validates its language tag and caches configuration lists", async () => {
  assert.throws(
    () => buildProvider(fakeTransport(() => ({ json: {} })).fetch, { language: "swedish" }),
    /canonical language tag/,
  );

  const transport = fakeTransport((url) => ({
    json: url.pathname.endsWith("/configuration/countries")
      ? [{ iso_3166_1: "SE", english_name: "Sweden", native_name: "Sverige" }]
      : ["en-US", "sv-SE"],
  }));
  const provider = buildProvider(transport.fetch);
  assert.deepEqual(await provider.screenCountries(), [
    { iso_3166_1: "SE", english_name: "Sweden", native_name: "Sverige" },
  ]);
  assert.deepEqual(await provider.screenPrimaryTranslations(), ["en-US", "sv-SE"]);
  await provider.screenCountries();
  assert.equal(transport.requests.length, 2, "the second country read is cached");
  assert.deepEqual(
    transport.requests.map((url) => url.pathname),
    ["/3/configuration/countries", "/3/configuration/primary_translations"],
  );
});
