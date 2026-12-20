import { test } from "node:test";
import assert from "node:assert/strict";

import {
  IntegrationError,
  MEDIA_BROWSER_MAX_LIMIT,
  MediaBrowserClient,
} from "../src/integrations/index.js";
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

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function client(fetchImpl: typeof fetch, timeoutMs?: number): MediaBrowserClient {
  return new MediaBrowserClient({
    baseUrl: "http://jelly.lan:8096/",
    apiKey: "secret-token",
    family: "jellyfin",
    fetch: fetchImpl,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
}

function embyClient(fetchImpl: typeof fetch): MediaBrowserClient {
  return new MediaBrowserClient({
    baseUrl: "http://emby.lan:8096/",
    apiKey: "secret-token",
    family: "emby",
    fetch: fetchImpl,
  });
}

function isKind(kind: string) {
  return (error: unknown): boolean => IntegrationError.is(error) && error.kind === kind;
}

const searchPayload = {
  Items: [
    {
      Id: "f3c1a2d4-1b2c-4d5e-8f90-123456789abc",
      Name: "The Quiet Signal",
      Type: "Movie",
      ProductionYear: 2021,
      Path: "/data/media/movies/The Quiet Signal (2021)/The Quiet Signal (2021) - Bluray-1080p.mkv",
      ProviderIds: { Tmdb: "81234", Imdb: "tt1234567" },
      DateCreated: "2026-11-30T20:04:00.0000000Z",
      MediaSources: [{ Id: "source-1", Container: "mkv" }],
      UserData: { Played: false },
    },
    {
      Id: "ep-0001",
      Name: "Pilot",
      Type: "Episode",
      ProductionYear: 2019,
      Path: "/data/media/tv/A Show (2019)/Season 01/A Show S01E01.mkv",
      ProviderIds: { Tvdb: "7654321" },
      DateCreated: "2026-11-29T18:00:00.0000000Z",
    },
    {
      Id: "audio-0001",
      Name: "Symphony No. 7 in A major",
      Type: "Audio",
      Path: "/data/media/music/Beethoven/Symphony No. 7.flac",
      ProviderIds: { MusicBrainzTrack: "track-1", MusicBrainzAlbum: "album-1" },
      DateCreated: "2026-11-28T09:30:00.0000000Z",
    },
  ],
  TotalRecordCount: 3,
  StartIndex: 0,
};

test("test() sends the MediaBrowser token to Jellyfin and accepts its system information", async () => {
  const { fetch, calls } = fakeFetch(() =>
    json({ ServerName: "jellyfin", Version: "10.10.0", OperatingSystem: "Linux" }),
  );
  const jellyfin = client(fetch);

  await jellyfin.test();

  assert.equal(calls.length, 1);
  const call = at(calls, 0);
  assert.equal(new URL(call.url).pathname, "/System/Info");
  assert.equal(call.init.method, "GET");
  const headers = new Headers(call.init.headers);
  assert.equal(headers.get("authorization"), 'MediaBrowser Token="secret-token"');
  assert.equal(headers.get("x-emby-token"), null);
  assert.equal(headers.get("accept"), "application/json");
});

test("test() sends the Emby token to Emby", async () => {
  const { fetch, calls } = fakeFetch(() =>
    json({ ProductName: "Emby Server", Version: "4.9" }),
  );

  await embyClient(fetch).test();

  const headers = new Headers(at(calls, 0).init.headers);
  assert.equal(headers.get("x-emby-token"), "secret-token");
  assert.equal(headers.get("authorization"), null);
});

test("test() accepts Emby as Emby and refuses a product mismatch", async () => {
  await embyClient(fakeFetch(() => json({ ProductName: "Emby Server", Version: "4.9" })).fetch).test();

  const embyAnswerOnJellyfin = client(
    fakeFetch(() => json({ ProductName: "Emby Server", Version: "4.9" })).fetch,
  );
  await assert.rejects(() => embyAnswerOnJellyfin.test(), isKind("invalid"));

  const jellyfinAnswerOnEmby = embyClient(
    fakeFetch(() => json({ ProductName: "Jellyfin Server", Version: "10.10" })).fetch,
  );
  await assert.rejects(() => jellyfinAnswerOnEmby.test(), isKind("invalid"));
});

test("test() maps 401 and 403 to auth without echoing the key", async () => {
  for (const status of [401, 403]) {
    const { fetch } = fakeFetch(() => new Response(null, { status }));
    const jellyfin = client(fetch);

    await assert.rejects(
      jellyfin.test(),
      (error: unknown) => {
        assert.equal(IntegrationError.is(error), true);
        if (!IntegrationError.is(error)) return false;
        assert.equal(error.kind, "auth");
        assert.equal(error.message.includes("secret-token"), false);
        return true;
      },
    );
  }
});

test("test() maps 404 to invalid and a network failure to unavailable", async () => {
  const missing = fakeFetch(() => new Response(null, { status: 404 }));
  await assert.rejects(client(missing.fetch).test(), isKind("invalid"));

  const offline = fakeFetch(() => {
    throw new TypeError("fetch failed");
  });
  await assert.rejects(client(offline.fetch).test(), isKind("unavailable"));
});

test("a 500 is unavailable", async () => {
  const { fetch } = fakeFetch(() => new Response(null, { status: 503 }));
  await assert.rejects(client(fetch).test(), isKind("unavailable"));
});

test("429 carries Retry-After only when the server sent one", async () => {
  const without = fakeFetch(() => new Response(null, { status: 429 }));
  await assert.rejects(client(without.fetch).test(), (error: unknown) => {
    assert.equal(IntegrationError.is(error), true);
    if (!IntegrationError.is(error)) return false;
    assert.equal(error.kind, "rate-limited");
    assert.equal(error.retryAfterMs, null);
    return true;
  });

  const withHeader = fakeFetch(
    () => new Response(null, { status: 429, headers: { "retry-after": "7" } }),
  );
  await assert.rejects(client(withHeader.fetch).test(), (error: unknown) => {
    assert.equal(IntegrationError.is(error), true);
    if (!IntegrationError.is(error)) return false;
    assert.equal(error.kind, "rate-limited");
    assert.equal(error.retryAfterMs, 7_000);
    return true;
  });
});

test("refreshLibrary posts exactly once", async () => {
  const { fetch, calls } = fakeFetch(() => new Response(null, { status: 204 }));
  await client(fetch).refreshLibrary();

  assert.equal(calls.length, 1);
  const call = at(calls, 0);
  assert.equal(new URL(call.url).pathname, "/Library/Refresh");
  assert.equal(call.init.method, "POST");
});

test("search() normalises a realistic Jellyfin payload", async () => {
  const { fetch, calls } = fakeFetch(() => json(searchPayload));
  const results = await client(fetch).search("quiet signal", 25);

  assert.deepEqual(results, [
    {
      id: "f3c1a2d4-1b2c-4d5e-8f90-123456789abc",
      name: "The Quiet Signal",
      type: "movie",
      productionYear: 2021,
      path: "/data/media/movies/The Quiet Signal (2021)/The Quiet Signal (2021) - Bluray-1080p.mkv",
      providerIds: { tmdb: "81234", imdb: "tt1234567" },
      dateCreated: "2026-11-30T20:04:00.0000000Z",
    },
    {
      id: "ep-0001",
      name: "Pilot",
      type: "episode",
      productionYear: 2019,
      path: "/data/media/tv/A Show (2019)/Season 01/A Show S01E01.mkv",
      providerIds: { tvdb: "7654321" },
      dateCreated: "2026-11-29T18:00:00.0000000Z",
    },
    {
      id: "audio-0001",
      name: "Symphony No. 7 in A major",
      type: "audio",
      path: "/data/media/music/Beethoven/Symphony No. 7.flac",
      providerIds: { musicbrainztrack: "track-1", musicbrainzalbum: "album-1" },
      dateCreated: "2026-11-28T09:30:00.0000000Z",
    },
  ]);

  const url = new URL(at(calls, 0).url);
  assert.equal(url.pathname, "/Items");
  assert.equal(url.searchParams.get("Recursive"), "true");
  assert.equal(url.searchParams.get("SearchTerm"), "quiet signal");
  assert.equal(url.searchParams.get("Limit"), "25");
  assert.equal(url.searchParams.get("Fields"), "Path,ProviderIds,DateCreated,Type");
});

test("search() bounds the limit and refuses an empty term", async () => {
  const { fetch, calls } = fakeFetch(() => json({ Items: [] }));
  const jellyfin = client(fetch);

  await jellyfin.search("anything", 10_000);
  assert.equal(new URL(at(calls, 0).url).searchParams.get("Limit"), String(MEDIA_BROWSER_MAX_LIMIT));

  await assert.rejects(jellyfin.search("   ", 5), isKind("invalid"));
  await assert.rejects(jellyfin.search("anything", 0), isKind("invalid"));
});

test("item() returns one normalised item, or null when the server answers without it", async () => {
  const found = fakeFetch(() => json({ Items: [searchPayload.Items[0]] }));
  const item = await client(found.fetch).item("f3c1a2d4-1b2c-4d5e-8f90-123456789abc");
  assert.equal(item?.id, "f3c1a2d4-1b2c-4d5e-8f90-123456789abc");
  assert.equal(item?.type, "movie");
  const url = new URL(at(found.calls, 0).url);
  assert.equal(url.searchParams.get("Ids"), "f3c1a2d4-1b2c-4d5e-8f90-123456789abc");
  assert.equal(url.searchParams.get("Limit"), "1");

  const empty = fakeFetch(() => json({ Items: [] }));
  assert.equal(await client(empty.fetch).item("absent"), null);

  const notFound = fakeFetch(() => new Response(null, { status: 404 }));
  assert.equal(await client(notFound.fetch).item("absent"), null);
});

test("recentlyAdded asks for newest movies, episodes and audio", async () => {
  const { fetch, calls } = fakeFetch(() => json({ Items: searchPayload.Items }));
  const results = await client(fetch).recentlyAdded(3);

  assert.equal(results.length, 3);
  const url = new URL(at(calls, 0).url);
  assert.equal(url.pathname, "/Items");
  assert.equal(url.searchParams.get("SortBy"), "DateCreated");
  assert.equal(url.searchParams.get("SortOrder"), "Descending");
  assert.equal(url.searchParams.get("IncludeItemTypes"), "Movie,Episode,Audio");
  assert.equal(url.searchParams.get("Limit"), "3");
  assert.equal(url.searchParams.get("Fields"), "Path,ProviderIds,DateCreated,Type");
});

test("a redirect is refused rather than followed with the token", async () => {
  const { fetch, calls } = fakeFetch(
    () => new Response(null, { status: 302, headers: { location: "http://elsewhere.example/" } }),
  );

  await assert.rejects(client(fetch).test(), (error: unknown) => {
    assert.equal(IntegrationError.is(error), true);
    if (!IntegrationError.is(error)) return false;
    assert.equal(error.kind, "invalid");
    assert.match(error.message, /redirect/i);
    return true;
  });
  assert.equal(at(calls, 0).init.redirect, "manual");
});

test("a timeout aborts the request and reports unavailable", async () => {
  let observed: AbortSignal | undefined;
  const { fetch } = fakeFetch((_url, init) => {
    observed = init.signal ?? undefined;
    return new Promise<Response>((_resolve, reject) => {
      const signal = init.signal;
      if (signal === undefined || signal === null) {
        reject(new Error("the client did not attach a timeout"));
        return;
      }
      signal.addEventListener("abort", () => reject(signal.reason as Error), { once: true });
    });
  });

  await assert.rejects(client(fetch, 25).test(), (error: unknown) => {
    assert.equal(IntegrationError.is(error), true);
    if (!IntegrationError.is(error)) return false;
    assert.equal(error.kind, "unavailable");
    assert.match(error.message, /timed out/i);
    return true;
  });
  assert.equal(observed?.aborted, true);
});

test("a 200 that is not JSON is invalid", async () => {
  const { fetch } = fakeFetch(
    () => new Response("<html>not the api</html>", { status: 200, headers: { "content-type": "text/html" } }),
  );
  await assert.rejects(client(fetch).test(), isKind("invalid"));
});

test("a payload without an Items array is invalid", async () => {
  const { fetch } = fakeFetch(() => json({ Results: [] }));
  await assert.rejects(client(fetch).search("anything", 5), isKind("invalid"));
});

test("favourites() reads music, movies and series and normalises the screen kinds", async () => {
  const { fetch, calls } = fakeFetch(() =>
    json({
      Items: [
        {
          Id: "movie-1",
          Name: "The Quiet Signal",
          Type: "Movie",
          ProviderIds: { Tmdb: "81234", Imdb: "tt1234567" },
        },
        {
          Id: "series-1",
          Name: "Signal Lost",
          Type: "Series",
          ProviderIds: { Tvdb: "7654321" },
        },
        {
          Id: "audio-1",
          Name: "Jóga",
          Type: "Audio",
          Album: "Homogenic",
          AlbumArtists: [{ Id: "artist-1", Name: "Björk" }],
          ProviderIds: { MusicBrainzAlbumArtist: "27617f1f-2a7b-44df-b345-0aedde68d28a" },
        },
        { Id: "unknown-1", Name: "Box set", Type: "BoxSet", ProviderIds: {} },
      ],
      TotalRecordCount: 4,
    }),
  );

  const favourites = await client(fetch).favourites("user-1", 10);

  assert.equal(calls.length, 1);
  const url = new URL(at(calls, 0).url);
  assert.equal(url.pathname, "/Items");
  assert.equal(url.searchParams.get("IsFavorite"), "true");
  assert.equal(
    url.searchParams.get("IncludeItemTypes"),
    "Audio,MusicAlbum,MusicArtist,Movie,Series",
  );
  assert.deepEqual(favourites, [
    {
      id: "movie-1",
      kind: "movie",
      name: "The Quiet Signal",
      providerIds: { tmdb: "81234", imdb: "tt1234567" },
    },
    {
      id: "series-1",
      kind: "series",
      name: "Signal Lost",
      providerIds: { tvdb: "7654321" },
    },
    {
      id: "audio-1",
      kind: "track",
      name: "Jóga",
      albumName: "Homogenic",
      albumArtistName: "Björk",
      providerIds: { musicbrainzalbumartist: "27617f1f-2a7b-44df-b345-0aedde68d28a" },
    },
  ]);
});

test("users() carries the administrator flag when the server reports a policy", async () => {
  const { fetch } = fakeFetch(() =>
    json([
      { Id: "admin-id", Name: "Admin", Policy: { IsAdministrator: true } },
      { Id: "user-id", Name: "Viewer", Policy: { IsAdministrator: false } },
      { Id: "plain-id", Name: "Plain" },
    ]),
  );

  assert.deepEqual(await client(fetch).users(), [
    { id: "admin-id", name: "Admin", isAdministrator: true },
    { id: "user-id", name: "Viewer", isAdministrator: false },
    { id: "plain-id", name: "Plain" },
  ]);
});

test("playlist listings and entries read the user-scoped Jellyfin endpoints", async () => {
  const { fetch, calls } = fakeFetch((url) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/Items") {
      assert.equal(parsed.searchParams.get("IncludeItemTypes"), "Playlist");
      assert.equal(parsed.searchParams.get("UserId"), "user-1");
      return json({
        Items: [
          {
            Id: "pl-1",
            Name: "New this month",
            MediaType: "Audio",
            ChildCount: 3,
            Path: "/config/data/playlists/New this month",
          },
        ],
        TotalRecordCount: 1,
      });
    }
    assert.equal(parsed.pathname, "/Playlists/pl-1/Items");
    assert.equal(parsed.searchParams.get("UserId"), "user-1");
    return json({
      Items: [
        {
          Id: "track-1",
          PlaylistItemId: "entry-1",
          Name: "One",
          Path: "/media/music/A/Album (2026)/01 - One.flac",
          ParentIndexNumber: 1,
          IndexNumber: 2,
        },
      ],
      TotalRecordCount: 1,
    });
  });
  const playlists = await client(fetch).playlists.list("user-1");
  assert.deepEqual(playlists, [
    {
      id: "pl-1",
      name: "New this month",
      mediaType: "Audio",
      itemCount: 3,
      path: "/config/data/playlists/New this month",
    },
  ]);
  const entries = await client(fetch).playlists.entries("pl-1", "user-1");
  assert.deepEqual(entries, [
    {
      entryId: "entry-1",
      itemId: "track-1",
      name: "One",
      path: "/media/music/A/Album (2026)/01 - One.flac",
      discNumber: 1,
      trackNumber: 2,
    },
  ]);
  assert.equal(at(calls, 0).init.method, "GET");
  assert.equal(at(calls, 1).init.method, "GET");
});

test("playlist entries return null for a playlist the server no longer has and paginate a long list", async () => {
  const missing = fakeFetch(() => json({ error: "not found" }, 404));
  assert.equal(await client(missing.fetch).playlists.entries("gone", "user-1"), null);

  const pages = fakeFetch((url) => {
    const parsed = new URL(url);
    const start = Number(parsed.searchParams.get("StartIndex") ?? "0");
    assert.equal(parsed.searchParams.get("Limit"), "2");
    const all = [
      { Id: "t1", PlaylistItemId: "e1" },
      { Id: "t2", PlaylistItemId: "e2" },
      { Id: "t3", PlaylistItemId: "e3" },
    ];
    return json({ Items: all.slice(start, start + 2), TotalRecordCount: all.length });
  });
  const paged = new MediaBrowserClient({
    baseUrl: "http://jelly.lan:8096",
    apiKey: "secret-token",
    family: "jellyfin",
    maxSearchLimit: 2,
    fetch: pages.fetch,
  });
  const entries = await paged.playlists.entries("pl-1", "user-1");
  assert.deepEqual(entries?.map((entry) => entry.entryId), ["e1", "e2", "e3"]);
  assert.equal(pages.calls.length, 2);
});

test("playlist creation, adding, removing and deletion send the Jellyfin request shapes", async () => {
  const { fetch, calls } = fakeFetch((url, init) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/Playlists" && init.method === "POST") {
      return json({ Id: "pl-new" }, 200);
    }
    return new Response(null, { status: 204 });
  });
  const jellyfin = client(fetch);
  const created = await jellyfin.playlists.create("user-1", {
    name: "New this month",
    mediaType: "audio",
    isPublic: true,
  });
  assert.deepEqual(created, { id: "pl-new" });
  const createCall = at(calls, 0);
  assert.equal(createCall.init.method, "POST");
  assert.equal(new Headers(createCall.init.headers).get("content-type"), "application/json");
  const createBody = createCall.init.body;
  if (typeof createBody !== "string") assert.fail("the playlist create body must be JSON text");
  assert.deepEqual(JSON.parse(createBody), {
    Name: "New this month",
    Ids: [],
    UserId: "user-1",
    MediaType: "Audio",
    IsPublic: true,
  });

  await jellyfin.playlists.addItems("pl-new", "user-1", ["t1", "t2"]);
  const addCall = at(calls, 1);
  const addUrl = new URL(addCall.url);
  assert.equal(addUrl.pathname, "/Playlists/pl-new/Items");
  assert.equal(addUrl.searchParams.get("ids"), "t1,t2");
  assert.equal(addUrl.searchParams.get("userId"), "user-1");
  assert.equal(addCall.init.method, "POST");

  await jellyfin.playlists.removeItems("pl-new", ["e1", "e2"]);
  const removeCall = at(calls, 2);
  const removeUrl = new URL(removeCall.url);
  assert.equal(removeUrl.pathname, "/Playlists/pl-new/Items");
  assert.equal(removeUrl.searchParams.get("entryIds"), "e1,e2");
  assert.equal(removeCall.init.method, "DELETE");

  await jellyfin.playlists.deletePlaylist("pl-new", "user-1");
  const deleteCall = at(calls, 3);
  assert.equal(new URL(deleteCall.url).pathname, "/Items/pl-new");
  assert.equal(deleteCall.init.method, "DELETE");
});

test("findAlbum matches by MusicBrainz release id, falls back to the folder path, and returns the album tracks", async () => {
  const { fetch, calls } = fakeFetch((url) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/Items" && parsed.searchParams.get("IncludeItemTypes") === "MusicAlbum") {
      assert.equal(parsed.searchParams.get("UserId"), "user-1");
      return json({
        Items: [
          {
            Id: "album-path",
            Name: "NITROUS",
            Path: "/media/music/Don Toliver/NITROUS (2026)",
            ProviderIds: {},
          },
          {
            Id: "album-mbid",
            Name: "NITROUS",
            Path: "/media/music/Don Toliver/NITROUS (2026)",
            ProviderIds: { MusicBrainzAlbum: "mbid-1" },
          },
        ],
      });
    }
    assert.equal(parsed.pathname, "/Items");
    assert.equal(parsed.searchParams.get("ParentId"), "album-mbid");
    assert.equal(parsed.searchParams.get("IncludeItemTypes"), "Audio");
    return json({
      Items: [
        {
          Id: "t1",
          Name: "CENTERSTAGE",
          Path: "/media/music/Don Toliver/NITROUS (2026)/01 - CENTERSTAGE.flac",
          ParentIndexNumber: 1,
          IndexNumber: 1,
        },
      ],
      TotalRecordCount: 1,
    });
  });
  const jellyfin = client(fetch);
  const byId = await jellyfin.playlists.findAlbum("user-1", {
    title: "NITROUS",
    artist: "Don Toliver",
    albumDirectory: "Don Toliver/NITROUS (2026)",
    releaseIds: ["mbid-1"],
  });
  assert.equal(byId?.albumId, "album-mbid");
  assert.deepEqual(byId?.tracks.map((track) => track.itemId), ["t1"]);

  const byPath = fakeFetch((url) => {
    const parsed = new URL(url);
    if (parsed.searchParams.get("IncludeItemTypes") === "MusicAlbum") {
      return json({
        Items: [
          {
            Id: "album-path",
            Name: "NITROUS",
            Path: "/media/music/Don Toliver/NITROUS (2026)",
            ProviderIds: {},
          },
        ],
      });
    }
    return json({ Items: [], TotalRecordCount: 0 });
  });
  const matched = await client(byPath.fetch).playlists.findAlbum("user-1", {
    title: "NITROUS",
    artist: "Don Toliver",
    albumDirectory: "Don Toliver/NITROUS (2026)",
    releaseIds: ["mbid-unknown"],
  });
  assert.equal(matched?.albumId, "album-path");

  const none = fakeFetch(() => json({ Items: [] }));
  assert.equal(
    await client(none.fetch).playlists.findAlbum("user-1", {
      title: "Absent",
      artist: null,
      albumDirectory: null,
      releaseIds: [],
    }),
    null,
  );
  assert.equal(at(calls, 0).init.method, "GET");
});
