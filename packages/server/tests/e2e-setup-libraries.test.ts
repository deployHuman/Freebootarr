/**
 * The wizard's library step through the real app.
 *
 * `POST /api/setup/libraries` has no injectable transport — it builds the
 * descriptor's client — so the seam is the base URL: this spec starts a real HTTP
 * stub on loopback and points the request at it. That is still the real app,
 * the real router and the shared client; only the stranger's server is a fake.
 *
 * The claims: a body missing a field is refused by name, a refused key is a 401
 * rather than an empty list, the libraries and suggested roots are the core
 * helpers' output verbatim, and every dead end comes back as a hint a person
 * can act on. No answer may ever carry the key.
 */

import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

import { postJson, startE2eApp, type E2eApp } from "./e2e-support.js";

const API_KEY = "jellyfin-setup-key-0123456789";

interface LibraryAnswer {
  app: string;
  libraries: {
    id?: string;
    name: string;
    collectionType: string;
    mediaType: string | null;
    locations: string[];
  }[];
  suggestions: { key: string; mediaType: string; path: string; library: string }[];
  hint: string | null;
}

interface StubState {
  requests: string[];
  seenKeys: string[];
  libraries: unknown[];
  mediaFolders: unknown[];
}

const stub: StubState = { requests: [], seenKeys: [], libraries: [], mediaFolders: [] };

function json(response: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  });
  response.end(payload);
}

/**
 * The key a Jellyfin or Emby request carries.
 *
 * Jellyfin refuses `X-Emby-Token` on current builds and wants
 * `Authorization: MediaBrowser Token="…"`; Emby documents the header. The
 * adapter picks per family, so the stub accepts both — otherwise it refuses a
 * request the product sent correctly and the test blames the wrong side.
 */
function keyOf(request: http.IncomingMessage): string {
  const header = request.headers["x-emby-token"];
  if (typeof header === "string") return header;
  const authorization = request.headers.authorization;
  if (typeof authorization !== "string") return "";
  const match = /^MediaBrowser Token="?(.+?)"?$/.exec(authorization.trim());
  return match?.[1] ?? "";
}

const listener: http.RequestListener = (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  stub.requests.push(`${request.method ?? "GET"} ${url.pathname}`);
  const key = keyOf(request);
  stub.seenKeys.push(key);

  if (key !== API_KEY) {
    json(response, 401, { error: "refused" });
    return;
  }

  if (request.method === "GET" && url.pathname === "/Library/VirtualFolders") {
    json(response, 200, stub.libraries);
    return;
  }
  if (request.method === "GET" && url.pathname === "/Library/MediaFolders") {
    json(response, 200, { Items: stub.mediaFolders });
    return;
  }
  json(response, 404, { error: "not found" });
};

let app: E2eApp;
let stubServer: http.Server;
let baseUrl = "";

before(async () => {
  stubServer = http.createServer(listener);
  await new Promise<void>((resolve) => stubServer.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(stubServer.address() as { port: number }).port}`;
  app = await startE2eApp({ env: { JELLYFIN_URL: "", JELLYFIN_API_KEY: "" } });
});

after(async () => {
  await app.close();
  await new Promise<void>((resolve) => stubServer.close(() => resolve()));
});

beforeEach(() => {
  stub.requests = [];
  stub.seenKeys = [];
  stub.libraries = [];
  stub.mediaFolders = [];
});

function errorMessage(body: unknown): string {
  return String((body as { error?: { message?: string } }).error?.message ?? "");
}

function assertNoKey(body: unknown): void {
  assert.equal(
    JSON.stringify(body).includes(API_KEY),
    false,
    "the answer carried the API key",
  );
}

test("a body without baseUrl or apiKey is a 400 that names the field", async () => {
  const noBase = await postJson(app, "/api/setup/libraries", { apiKey: API_KEY });
  assert.equal(noBase.status, 400);
  assert.match(errorMessage(noBase.body), /baseUrl/);

  const noKey = await postJson(app, "/api/setup/libraries", { baseUrl });
  assert.equal(noKey.status, 400);
  assert.match(errorMessage(noKey.body), /apiKey/);

  // A non-string is a caller mistake, not a value to coerce.
  const numericKey = await postJson(app, "/api/setup/libraries", { baseUrl, apiKey: 42 });
  assert.equal(numericKey.status, 400);
  assert.match(errorMessage(numericKey.body), /apiKey/);

  const blankBase = await postJson(app, "/api/setup/libraries", {
    baseUrl: "   ",
    apiKey: API_KEY,
  });
  assert.equal(blankBase.status, 400);
  assert.match(errorMessage(blankBase.body), /baseUrl/);

  const blankKey = await postJson(app, "/api/setup/libraries", {
    baseUrl,
    apiKey: "   ",
  });
  assert.equal(blankKey.status, 400);
  assert.match(errorMessage(blankKey.body), /apiKey/);

  for (const response of [noBase, noKey, numericKey, blankBase, blankKey]) {
    assertNoKey(response.body);
  }
  assert.deepEqual(stub.requests, [], "a refused body never reaches the upstream");
});

test("a key the server refuses is a 401, not an empty library list", async () => {
  stub.libraries = [{ Name: "Music", CollectionType: "music", Locations: [app.stateDir] }];

  const refused = await postJson(app, "/api/setup/libraries", {
    baseUrl,
    apiKey: "not-the-key",
  });
  assert.equal(refused.status, 401, JSON.stringify(refused.body));
  assert.match(errorMessage(refused.body), /refused the API key/);
  assert.equal(
    JSON.stringify(refused.body).includes("not-the-key"),
    false,
    "the refused key is not echoed",
  );
  // A refused key ends the call: the fallback route would report "no libraries"
  // for a server we were never allowed to read.
  assert.deepEqual(stub.requests, ["GET /Library/VirtualFolders"]);
});

test("the libraries and their suggested roots come back verbatim", async () => {
  const musicRoot = path.join(app.stateDir, "music");
  const moviesRoot = path.join(app.stateDir, "movies");
  fs.mkdirSync(musicRoot, { recursive: true });
  fs.mkdirSync(moviesRoot, { recursive: true });
  stub.libraries = [
    {
      Name: "Music",
      CollectionType: "music",
      Locations: [musicRoot, "/mnt/backup/music"],
      LibraryOptions: { PathInfos: [{ Path: musicRoot }] },
    },
    { Name: "Movies", CollectionType: "movies", Locations: [moviesRoot] },
  ];

  const response = await postJson(app, "/api/setup/libraries", { baseUrl, apiKey: API_KEY });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const body = response.body as LibraryAnswer;

  assert.equal(body.app, "jellyfin");
  assert.deepEqual(body.libraries, [
    {
      name: "Music",
      collectionType: "music",
      mediaType: "music",
      locations: [musicRoot, "/mnt/backup/music"],
    },
    { name: "Movies", collectionType: "movies", mediaType: "movie", locations: [moviesRoot] },
  ]);
  // One root per media type, the first location, and the key the setting uses.
  assert.deepEqual(body.suggestions, [
    { key: "media.music.library_root", mediaType: "music", path: musicRoot, library: "Music" },
    { key: "media.movie.library_root", mediaType: "movie", path: moviesRoot, library: "Movies" },
  ]);
  assert.equal(body.hint, null, "both paths exist here, so there is nothing to warn about");

  assert.deepEqual(stub.seenKeys, [API_KEY], "the key reached the upstream header");
  assertNoKey(response.body);
});

test("kind selects the adapter and comes back in the answer", async () => {
  stub.libraries = [
    { Name: "Music", CollectionType: "music", Locations: [app.stateDir] },
  ];
  const response = await postJson(app, "/api/setup/libraries", {
    kind: "emby",
    baseUrl,
    apiKey: API_KEY,
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal((response.body as LibraryAnswer).app, "emby");
  assert.equal(JSON.stringify(response.body).includes(API_KEY), false);
});

test("an unavailable media server is refused with its reason", async () => {
  const response = await postJson(app, "/api/setup/libraries", {
    kind: "kodi",
    baseUrl,
    apiKey: API_KEY,
  });
  assert.equal(response.status, 400, JSON.stringify(response.body));
  assert.match(errorMessage(response.body), /no adapter/);
});

test("libraries with nothing to suggest still answer, with a hint to pick by hand", async () => {
  stub.libraries = [
    { Name: "Home videos", CollectionType: "homevideos", Locations: [app.stateDir] },
    { Name: "Audiobooks", CollectionType: "music", Locations: [] },
  ];

  const response = await postJson(app, "/api/setup/libraries", { baseUrl, apiKey: API_KEY });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const body = response.body as LibraryAnswer;

  assert.equal(body.libraries.length, 2);
  assert.deepEqual(body.suggestions, []);
  assert.match(String(body.hint), /pick the folder by hand/);
  assertNoKey(response.body);
});

test("a server with no libraries is an answer, and the hint says what to do", async () => {
  const response = await postJson(app, "/api/setup/libraries", { baseUrl, apiKey: API_KEY });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const body = response.body as LibraryAnswer;

  assert.deepEqual(body.libraries, []);
  assert.deepEqual(body.suggestions, []);
  assert.match(String(body.hint), /no libraries configured yet/);
  assertNoKey(response.body);
});

test("a path this server cannot see is a hint, never a refusal", async () => {
  stub.libraries = [
    {
      Name: "Music",
      CollectionType: "music",
      Locations: ["/definitely-not-here-freebootarr/music"],
    },
  ];

  const response = await postJson(app, "/api/setup/libraries", { baseUrl, apiKey: API_KEY });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const body = response.body as LibraryAnswer;

  assert.deepEqual(body.suggestions, [
    {
      key: "media.music.library_root",
      mediaType: "music",
      path: "/definitely-not-here-freebootarr/music",
      library: "Music",
    },
  ]);
  assert.match(String(body.hint), /cannot see/);
  assert.match(String(body.hint), /\/definitely-not-here-freebootarr\/music/);
  assertNoKey(response.body);
});

test("a Plex library listing uses sections and their location paths", async () => {
  const PLEX_TOKEN = "plex-setup-key-0123456789";
  const plex = http.createServer((request, response) => {
    if (request.headers["x-plex-token"] !== PLEX_TOKEN) {
      json(response, 401, { error: "refused" });
      return;
    }
    if (request.url === "/library/sections") {
      json(response, 200, {
        MediaContainer: {
          size: 1,
          Directory: [
            {
              key: "1",
              type: "movie",
              title: "Movies",
              Location: [{ path: app.stateDir }],
            },
          ],
        },
      });
      return;
    }
    json(response, 404, { error: "not found" });
  });
  await new Promise<void>((resolve) => plex.listen(0, "127.0.0.1", resolve));
  const plexUrl = `http://127.0.0.1:${(plex.address() as { port: number }).port}`;
  try {
    const response = await postJson(app, "/api/setup/libraries", {
      kind: "plex",
      baseUrl: plexUrl,
      apiKey: PLEX_TOKEN,
    });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const body = response.body as LibraryAnswer;
    assert.equal(body.app, "plex");
    assert.equal(body.libraries.length, 1);
    assert.equal(body.libraries[0]?.name, "Movies");
    assert.equal(body.libraries[0]?.mediaType, "movie");
    assert.equal(body.suggestions[0]?.key, "media.movie.library_root");
    assert.equal(JSON.stringify(body).includes(PLEX_TOKEN), false);
  } finally {
    await new Promise<void>((resolve) => plex.close(() => resolve()));
  }
});
