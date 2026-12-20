import { test } from "node:test";
import assert from "node:assert/strict";

import type { Logger } from "../src/logs/logger.js";
import {
  ProviderError,
  TmdbProvider,
  type TmdbFetchLike,
  type TmdbOptions,
} from "../src/metadata/index.js";
import {
  createScreenMetadataService,
  rankScreenCandidate,
  ScreenMetadataService,
  type ScreenSearchCandidate,
} from "../src/metadata/screen.js";
import { at } from "./support-at.js";

const API_KEY = "test-api-key-0123456789";
const FIXED_NOW = Date.UTC(2026, 11, 11, 17, 0, 0);

interface FakeReply {
  readonly status?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly json?: unknown;
  readonly text?: string;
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

function buildProvider(
  fetch: TmdbFetchLike,
  overrides: Partial<TmdbOptions> = {},
): TmdbProvider {
  return new TmdbProvider({
    apiKey: API_KEY,
    fetch,
    requestIntervalMs: 0,
    now: () => FIXED_NOW,
    logger: quietLogger(),
    ...overrides,
  });
}

const MATRIX = {
  id: 603,
  imdb_id: "tt0133093",
  title: "The Matrix",
  original_title: "The Matrix",
  release_date: "1999-03-31",
  overview: "A hacker learns the truth.",
  runtime: 136,
  poster_path: "/matrix-poster.jpg",
  backdrop_path: "/matrix-backdrop.jpg",
  genres: [
    { id: 28, name: "Action" },
    { id: 878, name: "Science Fiction" },
  ],
  status: "Released",
};

const THRONES = {
  id: 1399,
  name: "Game of Thrones",
  original_name: "Game of Thrones",
  first_air_date: "2011-04-17",
  overview: "Noble families vie for control.",
  episode_run_time: [60],
  poster_path: "/thrones-poster.jpg",
  backdrop_path: "/thrones-backdrop.jpg",
  genres: [
    { id: 10765, name: "Sci-Fi & Fantasy" },
    { id: 18, name: "Drama" },
  ],
  seasons: [
    {
      season_number: 0,
      name: "Specials",
      overview: "",
      air_date: null,
      episode_count: 2,
      poster_path: null,
    },
    {
      season_number: 1,
      name: "Season 1",
      overview: "Winter is coming.",
      air_date: "2011-04-17",
      episode_count: 10,
      poster_path: "/season-one.jpg",
    },
  ],
};

const SEASON_ONE = {
  season_number: 1,
  name: "Season 1",
  overview: "Winter is coming.",
  air_date: "2011-04-17",
  episode_count: 10,
  poster_path: "/season-one.jpg",
  episodes: [
    {
      id: 63056,
      season_number: 1,
      episode_number: 1,
      name: "Winter Is Coming",
      overview: "Ned Stark leaves the North.",
      air_date: "2011-04-17",
      runtime: 62,
      still_path: "/episode-one-still.jpg",
    },
  ],
};

const EPISODE_ONE = {
  id: 63056,
  season_number: 1,
  episode_number: 1,
  name: "Winter Is Coming",
  overview: "Ned Stark leaves the North.",
  air_date: "2011-04-17",
  runtime: 62,
  still_path: "/episode-one-still.jpg",
};

test("a movie maps artwork paths, runtime and genres, and keeps the raw payload", async () => {
  const transport = fakeTransport(() => ({ json: MATRIX }));
  const service = createScreenMetadataService({ tmdb: buildProvider(transport.fetch) });

  const title = await service.movie("603");

  const request = at(transport.requests, 0);
  assert.equal(request.pathname, "/3/movie/603");
  assert.equal(request.searchParams.get("language"), "en-US");
  assert.equal(request.searchParams.get("api_key"), API_KEY);

  assert.deepEqual(title, {
    provider: "tmdb",
    id: "603",
    kind: "movie",
    title: "The Matrix",
    originalTitle: "The Matrix",
    year: 1999,
    releaseDate: "1999-03-31",
    endDate: null,
    overview: "A hacker learns the truth.",
    tagline: null,
    runtimeMinutes: 136,
    status: "Released",
    homepage: null,
    certification: null,
    rating: null,
    genres: ["Action", "Science Fiction"],
    countries: [],
    studios: [],
    keywords: [],
    directors: [],
    writers: [],
    creators: [],
    cast: [],
    collection: null,
    seasons: [],
    externalIds: { imdb: "tt0133093", tvdb: null },
    artwork: [
      {
        provider: "tmdb",
        path: "/matrix-poster.jpg",
        kind: "poster",
        width: null,
        height: null,
        language: null,
      },
      {
        provider: "tmdb",
        path: "/matrix-backdrop.jpg",
        kind: "backdrop",
        width: null,
        height: null,
        language: null,
      },
    ],
    raw: MATRIX,
  });
  assert.ok(!JSON.stringify(title).includes(API_KEY));
});

test("a series uses the tv payload's name, first air date and episode runtime", async () => {
  const transport = fakeTransport(() => ({ json: THRONES }));
  const service = new ScreenMetadataService(buildProvider(transport.fetch));

  const title = await service.series("1399");

  assert.equal(at(transport.requests, 0).pathname, "/3/tv/1399");
  assert.equal(title.kind, "series");
  assert.equal(title.id, "1399");
  assert.equal(title.title, "Game of Thrones");
  assert.equal(title.originalTitle, "Game of Thrones");
  assert.equal(title.year, 2011);
  assert.equal(title.runtimeMinutes, 60);
  assert.deepEqual(title.genres, ["Sci-Fi & Fantasy", "Drama"]);
  assert.deepEqual(title.artwork, [
    {
      provider: "tmdb",
      path: "/thrones-poster.jpg",
      kind: "poster",
      width: null,
      height: null,
      language: null,
    },
    {
      provider: "tmdb",
      path: "/thrones-backdrop.jpg",
      kind: "backdrop",
      width: null,
      height: null,
      language: null,
    },
  ]);
});

test("seasons maps the series document's season list without a second request", async () => {
  const transport = fakeTransport(() => ({ json: THRONES }));
  const service = createScreenMetadataService({ tmdb: buildProvider(transport.fetch) });

  const seasons = await service.seasons("1399");

  assert.equal(transport.requests.length, 1);
  assert.equal(at(transport.requests, 0).pathname, "/3/tv/1399");
  assert.equal(seasons.length, 2);
  assert.deepEqual(at(seasons, 0), {
    seriesId: "1399",
    seasonNumber: 0,
    name: "Specials",
    overview: null,
    airDate: null,
    episodeCount: 2,
    poster: null,
  });
  assert.deepEqual(at(seasons, 1), {
    seriesId: "1399",
    seasonNumber: 1,
    name: "Season 1",
    overview: "Winter is coming.",
    airDate: "2011-04-17",
    episodeCount: 10,
    poster: {
      provider: "tmdb",
      path: "/season-one.jpg",
      kind: "poster",
      width: null,
      height: null,
      language: null,
    },
  });
});

test("one season reads /tv/{id}/season/{n} and maps its poster", async () => {
  const transport = fakeTransport(() => ({ json: SEASON_ONE }));
  const service = createScreenMetadataService({ tmdb: buildProvider(transport.fetch) });

  const season = await service.season("1399", 1);

  const request = at(transport.requests, 0);
  assert.equal(request.pathname, "/3/tv/1399/season/1");
  assert.equal(request.searchParams.get("language"), "en-US");
  assert.deepEqual(season, {
    seriesId: "1399",
    seasonNumber: 1,
    name: "Season 1",
    overview: "Winter is coming.",
    airDate: "2011-04-17",
    episodeCount: 10,
    poster: {
      provider: "tmdb",
      path: "/season-one.jpg",
      kind: "poster",
      width: null,
      height: null,
      language: null,
    },
    episodes: [
      {
        seriesId: "1399",
        seasonNumber: 1,
        episodeNumber: 1,
        id: "63056",
        title: "Winter Is Coming",
        overview: "Ned Stark leaves the North.",
        airDate: "2011-04-17",
        runtimeMinutes: 62,
        still: {
          provider: "tmdb",
          path: "/episode-one-still.jpg",
          kind: "still",
          width: null,
          height: null,
          language: null,
        },
      },
    ],
  });
});

test("one episode reads /tv/{id}/season/{n}/episode/{m} and maps its still", async () => {
  const transport = fakeTransport(() => ({ json: EPISODE_ONE }));
  const service = createScreenMetadataService({ tmdb: buildProvider(transport.fetch) });

  const episode = await service.episode("1399", 1, 1);

  const request = at(transport.requests, 0);
  assert.equal(request.pathname, "/3/tv/1399/season/1/episode/1");
  assert.deepEqual(episode, {
    seriesId: "1399",
    seasonNumber: 1,
    episodeNumber: 1,
    id: "63056",
    title: "Winter Is Coming",
    overview: "Ned Stark leaves the North.",
    airDate: "2011-04-17",
    runtimeMinutes: 62,
    still: {
      provider: "tmdb",
      path: "/episode-one-still.jpg",
      kind: "still",
      width: null,
      height: null,
      language: null,
    },
  });
});

test("findByExternalId maps the first /find result and names the source", async () => {
  const transport = fakeTransport((url) => {
    if (url.pathname === "/3/find/tt0133093") {
      return { json: { movie_results: [MATRIX], tv_results: [], person_results: [] } };
    }
    return { json: { movie_results: [], tv_results: [THRONES], person_results: [] } };
  });
  const service = createScreenMetadataService({ tmdb: buildProvider(transport.fetch) });

  const movie = await service.findByExternalId("imdb", "tt0133093");
  const imdbRequest = at(transport.requests, 0);
  assert.equal(imdbRequest.pathname, "/3/find/tt0133093");
  assert.equal(imdbRequest.searchParams.get("external_source"), "imdb_id");
  assert.equal(movie?.kind, "movie");
  assert.equal(movie?.id, "603");
  assert.equal(movie?.title, "The Matrix");

  const series = await service.findByExternalId("tvdb", "1399");
  const tvdbRequest = at(transport.requests, 1);
  assert.equal(tvdbRequest.pathname, "/3/find/1399");
  assert.equal(tvdbRequest.searchParams.get("external_source"), "tvdb_id");
  assert.equal(series?.kind, "series");
  assert.equal(series?.id, "1399");
});

test("findByExternalId returns null when neither result list holds the id", async () => {
  const transport = fakeTransport(() => ({
    json: { movie_results: [], tv_results: [], person_results: [] },
  }));
  const service = createScreenMetadataService({ tmdb: buildProvider(transport.fetch) });

  assert.equal(await service.findByExternalId("imdb", "tt9999999"), null);
});

function candidate(overrides: Partial<ScreenSearchCandidate> = {}): ScreenSearchCandidate {
  return {
    provider: "tmdb",
    id: "603",
    kind: "movie",
    title: "The Matrix",
    originalTitle: null,
    year: 1999,
    overview: null,
    poster: null,
    score: null,
    ...overrides,
  };
}

test("rankScreenCandidate puts an exact title and year above every near miss", () => {
  const exact = candidate();

  assert.equal(rankScreenCandidate({ title: "the matrix", year: 1999 }, exact), 1);
  assert.equal(rankScreenCandidate({ title: "The Matrix", year: 2000 }, exact), 0.75);
  assert.equal(rankScreenCandidate({ title: "The Matrix", year: null }, exact), 0.6);
  assert.equal(rankScreenCandidate({ title: "The Matrix" }, exact), 0.6);
  assert.equal(rankScreenCandidate({ title: "Matrix", year: 1999 }, exact), 0.5);
  assert.equal(rankScreenCandidate({ title: "Matrix", year: null }, exact), 0.3);
  assert.equal(rankScreenCandidate({ title: "Heat", year: 1995 }, exact), 0);

  // Case, punctuation, spacing and diacritics are not identity.
  const amelie = candidate({ title: "Amélie", year: 2001 });
  assert.equal(rankScreenCandidate({ title: "  AMELIE!! ", year: 2001 }, amelie), 1);
});

test("rankScreenCandidate reads the original title and ignores apostrophes", () => {
  const localized = candidate({
    title: "Clarksons gård",
    originalTitle: "Clarkson's Farm",
    year: 2021,
  });
  assert.equal(rankScreenCandidate({ title: "Clarksons Farm", year: 2021 }, localized), 1);
  assert.equal(rankScreenCandidate({ title: "Clarksons Farm" }, localized), 0.6);
  assert.equal(rankScreenCandidate({ title: "Something Else" }, localized), 0);
});

test("search ranks a wrong year and a partial title below the exact match", async () => {
  const transport = fakeTransport(() => ({
    json: {
      results: [
        { id: 604, title: "The Matrix", release_date: "1998-12-31" },
        {
          id: 603,
          title: "The Matrix",
          original_title: "The Matrix",
          release_date: "1999-03-31",
          overview: "A hacker learns the truth.",
          poster_path: "/right.jpg",
        },
        { id: 605, title: "The Matrix Reloaded", release_date: "2003-05-15" },
        { id: 606, title: "Something Else", release_date: "1999-01-01" },
      ],
    },
  }));
  const service = createScreenMetadataService({ tmdb: buildProvider(transport.fetch) });

  const results = await service.search("movie", "the MATRIX!", 1999);

  assert.equal(at(transport.requests, 0).pathname, "/3/search/movie");
  assert.equal(at(transport.requests, 0).searchParams.get("query"), "the MATRIX!");
  assert.deepEqual(results.map((result) => result.id), ["603", "604", "605", "606"]);
  assert.deepEqual(results.map((result) => result.score), [1, 0.75, 0.3, 0]);
  assert.equal(at(results, 0).poster?.path, "/right.jpg");
  assert.equal(at(results, 0).year, 1999);
  assert.equal(at(results, 1).year, 1998);
});

test("a series search maps the tv field names and poster", async () => {
  const transport = fakeTransport(() => ({
    json: {
      results: [
        {
          id: 1399,
          name: "Game of Thrones",
          original_name: "A Song of Ice and Fire",
          first_air_date: "2011-04-17",
          overview: "Noble families vie for control.",
          poster_path: "/thrones-poster.jpg",
        },
      ],
    },
  }));
  const service = createScreenMetadataService({ tmdb: buildProvider(transport.fetch) });

  const results = await service.search("series", "Game of Thrones");

  assert.equal(at(transport.requests, 0).pathname, "/3/search/tv");
  assert.equal(results.length, 1);
  const candidate = at(results, 0);
  assert.equal(candidate.kind, "series");
  assert.equal(candidate.id, "1399");
  assert.equal(candidate.title, "Game of Thrones");
  assert.equal(candidate.originalTitle, "A Song of Ice and Fire");
  assert.equal(candidate.year, 2011);
  assert.equal(candidate.poster?.path, "/thrones-poster.jpg");
  // No year was given, so an exact title scores in the title-only band.
  assert.equal(candidate.score, 0.6);
});

test("a partial payload is invalid-response, never a half-filled title", async () => {
  async function expectInvalid(label: string, run: () => Promise<unknown>): Promise<void> {
    await assert.rejects(
      run,
      (error: unknown) => {
        assert.ok(ProviderError.is(error), `${label}: expected a ProviderError`);
        assert.equal(error.kind, "invalid-response", `${label}: wrong kind`);
        return true;
      },
    );
  }

  function serviceFor(reply: FakeReply): ScreenMetadataService {
    return createScreenMetadataService({
      tmdb: buildProvider(fakeTransport(() => reply).fetch),
    });
  }

  await expectInvalid("a movie without a title", () => serviceFor({ json: { id: 603 } }).movie("603"));
  await expectInvalid("a search result without a title", () =>
    serviceFor({ json: { results: [{ id: 603 }] } }).search("movie", "The Matrix"),
  );
  await expectInvalid("a season without a season number", () =>
    serviceFor({ json: { name: "Season 1" } }).season("1399", 1),
  );
  await expectInvalid("an episode without an episode number", () =>
    serviceFor({ json: { season_number: 1, runtime: 60 } }).episode("1399", 1, 1),
  );
});

test("a 404 is missing and a 429 is rate-limited through the service", async () => {
  const missing = createScreenMetadataService({
    tmdb: buildProvider(fakeTransport(() => ({ status: 404, json: { status_code: 34 } })).fetch),
  });
  await assert.rejects(
    () => missing.movie("404404"),
    (error: unknown) => {
      assert.ok(ProviderError.is(error));
      assert.equal(error.kind, "missing");
      assert.ok(!error.message.includes(API_KEY));
      return true;
    },
  );

  const limited = createScreenMetadataService({
    tmdb: buildProvider(
      fakeTransport(() => ({
        status: 429,
        headers: { "retry-after": "2" },
        json: { status_message: "rate limited" },
      })).fetch,
    ),
  });
  await assert.rejects(
    () => limited.search("movie", "The Matrix"),
    (error: unknown) => {
      assert.ok(ProviderError.is(error));
      assert.equal(error.kind, "rate-limited");
      assert.equal(error.retryAfterMs, 2_000);
      assert.ok(!error.message.includes(API_KEY));
      return true;
    },
  );
});

test("screen reads reuse the provider's payload cache, including the series document", async () => {
  const transport = fakeTransport((url) => {
    if (url.pathname === "/3/tv/1399") return { json: THRONES };
    if (url.pathname === "/3/tv/1399/season/1") return { json: SEASON_ONE };
    if (url.pathname === "/3/tv/1399/season/1/episode/1") return { json: EPISODE_ONE };
    return { status: 404 };
  });
  const service = createScreenMetadataService({ tmdb: buildProvider(transport.fetch) });

  await service.series("1399");
  await service.series("1399");
  assert.equal(transport.requests.length, 1);

  await service.season("1399", 1);
  await service.season("1399", 1);
  assert.equal(transport.requests.length, 2);

  await service.episode("1399", 1, 1);
  await service.episode("1399", 1, 1);
  assert.equal(transport.requests.length, 3);

  // `seasons` reads the same series document as `series`, so it is cached too.
  await service.seasons("1399");
  assert.equal(transport.requests.length, 3);
});
