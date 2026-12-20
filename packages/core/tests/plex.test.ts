import { test } from "node:test";
import assert from "node:assert/strict";

import { CONFIG } from "../src/config/index.js";
import { IntegrationError, PlexClient } from "../src/integrations/index.js";
import { at } from "./support-at.js";

interface FetchCall {
  readonly url: string;
  readonly init: RequestInit;
}

type Responder = (url: string, init: RequestInit) => Response | Promise<Response>;

function fakeFetch(responder: Responder): { fetch: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const impl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const request = init ?? {};
    calls.push({ url, init: request });
    return responder(url, request);
  };
  return { fetch: impl, calls };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function client(
  fetchImpl: typeof fetch,
  options: { maxSearchLimit?: number; maxRefreshSections?: number } = {},
): PlexClient {
  return new PlexClient({
    baseUrl: "http://plex.lan:32400/",
    token: "plex-secret",
    clientIdentifier: "freebootarr-instance-1",
    product: "Freebootarr",
    version: "0.1",
    platform: "Node",
    fetch: fetchImpl,
    ...options,
  });
}

function isKind(kind: string) {
  return (error: unknown): boolean => IntegrationError.is(error) && error.kind === kind;
}

const SECTION_PAYLOAD = {
  MediaContainer: {
    size: 3,
    Directory: [
      {
        key: "1",
        type: "movie",
        title: "Movies",
        Location: [{ path: "/media/movies" }],
      },
      {
        key: "2",
        type: "show",
        title: "TV",
        Location: { path: "/media/tv" },
      },
      { key: "3", type: "photo", title: "Photos", Location: [{ path: "/media/photos" }] },
    ],
  },
};

const MOVIE = {
  ratingKey: "42",
  title: "Arrival",
  type: "movie",
  year: 2016,
  addedAt: 1_764_547_200,
  Guid: [{ id: "imdb://tt2543164" }, { id: "tmdb://329865" }],
  Media: [{ Part: [{ file: "/media/movies/Arrival (2016)/Arrival.mkv" }] }],
};

test("test() proves the token against an authenticated library listing", async () => {
  const { fetch, calls } = fakeFetch(() => json(SECTION_PAYLOAD));
  await client(fetch).test();

  assert.equal(calls.length, 1);
  assert.equal(new URL(at(calls, 0).url).pathname, "/library/sections");
  const headers = new Headers(at(calls, 0).init.headers);
  assert.equal(headers.get("x-plex-token"), "plex-secret");
  assert.equal(headers.get("x-plex-client-identifier"), "freebootarr-instance-1");
  assert.equal(headers.get("x-plex-product"), "Freebootarr");
  assert.equal(headers.get("x-plex-version"), "0.1");
  assert.equal(headers.get("x-plex-platform"), "Node");
  assert.equal(headers.get("accept"), "application/json");
  assert.equal(
    calls.some((call) => call.url.includes("plex-secret")),
    false,
    "the token never reaches a URL",
  );
});

test("test() maps a refused token to auth without echoing it", async () => {
  const { fetch } = fakeFetch(() => json({ error: "unauthorized" }, 401));
  await assert.rejects(
    () => client(fetch).test(),
    (error: unknown) =>
      IntegrationError.is(error) &&
      error.kind === "auth" &&
      !error.message.includes("plex-secret"),
  );
});

test("test() refuses XML and a body that is not a MediaContainer", async () => {
  const xml = fakeFetch(
    () =>
      new Response("<MediaContainer/>", {
        status: 200,
        headers: { "content-type": "application/xml" },
      }),
  );
  await assert.rejects(() => client(xml.fetch).test(), isKind("invalid"));

  const notPlex = fakeFetch(() => json({ hello: "world" }));
  await assert.rejects(
    () => client(notPlex.fetch).test(),
    (error: unknown) =>
      IntegrationError.is(error) && /not a Plex MediaContainer/.test(error.message),
  );
});

test("libraries() maps section keys, types and location paths", async () => {
  const { fetch } = fakeFetch(() => json(SECTION_PAYLOAD));
  const libraries = await client(fetch).libraries();

  assert.deepEqual(libraries, [
    {
      id: "1",
      name: "Movies",
      collectionType: "movies",
      locations: ["/media/movies"],
      mediaType: "movie",
    },
    {
      id: "2",
      name: "TV",
      collectionType: "tvshows",
      locations: ["/media/tv"],
      mediaType: "tv",
    },
    {
      id: "3",
      name: "Photos",
      collectionType: "photo",
      locations: ["/media/photos"],
      mediaType: null,
    },
  ]);
});

test("search() asks for JSON, flattens hubs and normalises the item", async () => {
  const { fetch, calls } = fakeFetch(() =>
    json({
      MediaContainer: {
        Hub: [
          { type: "movie", Metadata: [MOVIE] },
          {
            type: "artist",
            Directory: [{ ratingKey: "7", title: "A Band", type: "artist" }],
          },
        ],
      },
    }),
  );

  const items = await client(fetch).search("Arrival", 5);

  assert.equal(items.length, 2);
  assert.deepEqual(items[0], {
    id: "42",
    name: "Arrival",
    type: "movie",
    productionYear: 2016,
    path: "/media/movies/Arrival (2016)/Arrival.mkv",
    providerIds: { imdb: "tt2543164", tmdb: "329865" },
    dateCreated: new Date(1_764_547_200 * 1000).toISOString(),
  });
  assert.equal(items[1]?.type, "other");

  const url = new URL(at(calls, 0).url);
  assert.equal(url.pathname, "/hubs/search");
  assert.equal(url.searchParams.get("query"), "Arrival");
  assert.equal(url.searchParams.get("limit"), "5");
});

test("search() falls back to a section listing when /hubs/search is absent", async () => {
  const { fetch, calls } = fakeFetch((url) => {
    const path = new URL(url).pathname;
    if (path === "/hubs/search") return json({ error: "not found" }, 404);
    if (path === "/library/sections") return json(SECTION_PAYLOAD);
    if (path === "/library/sections/1/all") {
      return json({ MediaContainer: { Metadata: [MOVIE] } });
    }
    if (path === "/library/sections/2/all") {
      return json({ MediaContainer: { Metadata: [] } });
    }
    return json({ error: "not found" }, 404);
  });

  const items = await client(fetch).search("Arrival", 5);

  assert.equal(items.length, 1);
  assert.equal(items[0]?.id, "42");
  const all = calls.find((call) => new URL(call.url).pathname === "/library/sections/1/all");
  assert.ok(all !== undefined);
  assert.equal(new URL(all.url).searchParams.get("title"), "Arrival");
  const headers = new Headers(all.init.headers);
  assert.equal(headers.get("x-plex-container-size"), "5");
});

test("search() clamps the limit to the configured ceiling", async () => {
  const { fetch, calls } = fakeFetch(() => json({ MediaContainer: { Hub: [] } }));
  await client(fetch, { maxSearchLimit: 7 }).search("x", 500);
  assert.equal(new URL(at(calls, 0).url).searchParams.get("limit"), "7");
  assert.equal(CONFIG.integrations.searchLimitMax.default, 100);
});

test("item() returns one item, or null when Plex answers 404", async () => {
  const found = fakeFetch(() => json({ MediaContainer: { Metadata: [MOVIE] } }));
  assert.equal((await client(found.fetch).item("42"))?.id, "42");

  const absent = fakeFetch(() => json({ error: "not found" }, 404));
  assert.equal(await client(absent.fetch).item("42"), null);
});

test("recentlyAdded() pages with the Plex headers", async () => {
  const { fetch, calls } = fakeFetch(() => json({ MediaContainer: { Metadata: [MOVIE] } }));
  const items = await client(fetch).recentlyAdded(3);

  assert.equal(items.length, 1);
  const headers = new Headers(at(calls, 0).init.headers);
  assert.equal(headers.get("x-plex-container-start"), "0");
  assert.equal(headers.get("x-plex-container-size"), "3");
});

test("refreshLibrary() prefers the whole-server refresh", async () => {
  const { fetch, calls } = fakeFetch(() => json({ MediaContainer: { size: 0 } }));
  await client(fetch).refreshLibrary();
  assert.equal(calls.length, 1);
  assert.equal(new URL(at(calls, 0).url).pathname, "/library/sections/refresh");
  assert.equal(at(calls, 0).init.method, "GET");
});

test("refreshLibrary() falls back to a bounded section sweep", async () => {
  const { fetch, calls } = fakeFetch((url) => {
    const path = new URL(url).pathname;
    if (path === "/library/sections/refresh") return json({ error: "not found" }, 404);
    if (path === "/library/sections") return json(SECTION_PAYLOAD);
    if (path.endsWith("/refresh")) return json({ MediaContainer: { size: 0 } });
    return json({ error: "not found" }, 404);
  });

  await client(fetch, { maxRefreshSections: 1 }).refreshLibrary();

  const refreshes = calls.filter((call) => new URL(call.url).pathname.endsWith("/refresh"));
  assert.equal(refreshes.length, 2, "the whole-server 404 plus one bounded section refresh");
  assert.ok(refreshes.some((call) => new URL(call.url).pathname === "/library/sections/1/refresh"));
  assert.equal(
    refreshes.some((call) => new URL(call.url).pathname === "/library/sections/2/refresh"),
    false,
    "the section bound is respected",
  );
});
