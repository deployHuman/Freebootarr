/**
 * The hearts-only Jellyfin path over HTTP.
 *
 * The integration route builds its own media-server client, so the seam is a
 * loopback Jellyfin stub: the test drives the real instance store, the real
 * adapter, the real candidate table and the real taste route. The stub returns
 * the same shape Jellyfin 12.x returns for `/Users` and `/Items?IsFavorite=true`.
 */

import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import {
  callJson,
  postJson,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

const API_KEY = "jellyfin-inbox-e2e-key-0123456789";
const USER_ID = "aaaaaaaa-1111-2222-3333-444444444444";
const ARTIST = "b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d";
const OTHER_ARTIST = "55555555-5555-5555-5555-555555555555";
const THIRD_ARTIST = "66666666-6666-6666-6666-666666666666";

interface StubState {
  readonly requests: string[];
  items: Record<string, unknown>[];
}

const stub: StubState = { requests: [], items: [] };

function json(response: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  });
  response.end(payload);
}

function track(
  id: string,
  name: string,
  albumArtist: { mbid: string; name: string },
  options: { trackArtistMbid?: string; album?: string } = {},
): Record<string, unknown> {
  return {
    Id: id,
    Name: name,
    Type: "Audio",
    Album: options.album ?? "Album",
    Artists: [albumArtist.name],
    AlbumArtists: [{ Id: "artist-item", Name: albumArtist.name }],
    ProviderIds: {
      MusicBrainzAlbumArtist: albumArtist.mbid,
      ...(options.trackArtistMbid === undefined
        ? {}
        : { MusicBrainzArtist: options.trackArtistMbid }),
    },
  };
}

const listener: http.RequestListener = (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  stub.requests.push(`${request.method ?? "GET"} ${url.pathname}`);

  const header = request.headers.authorization;
  const presented =
    typeof header === "string" && header.startsWith("MediaBrowser Token=")
      ? (JSON.parse(header.slice("MediaBrowser Token=".length)) as string)
      : null;
  if (presented !== API_KEY) {
    json(response, 401, { error: "refused" });
    return;
  }

  if (request.method === "GET" && url.pathname === "/System/Info") {
    json(response, 200, { ServerName: "jellyfin-inbox", Version: "12.4.0" });
    return;
  }
  if (request.method === "GET" && url.pathname === "/Users") {
    json(response, 200, [{ Id: USER_ID, Name: "Ada" }]);
    return;
  }
  if (request.method === "GET" && url.pathname === "/Items") {
    if (url.searchParams.get("IsFavorite") !== "true") {
      json(response, 200, { Items: [], TotalRecordCount: 0 });
      return;
    }
    json(response, 200, { Items: stub.items, TotalRecordCount: stub.items.length });
    return;
  }
  json(response, 404, { error: "not found" });
};

let app: E2eApp;
let stubServer: http.Server;
let baseUrl = "";
let instanceId = "";

before(async () => {
  stubServer = http.createServer(listener);
  await new Promise<void>((resolve) => stubServer.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(stubServer.address() as { port: number }).port}`;
  app = await startE2eApp({ env: { JELLYFIN_URL: "", JELLYFIN_API_KEY: "" } });

  const created = await postJson(app, "/api/integrations", {
    kind: "jellyfin",
    name: "Home Jellyfin",
    baseUrl,
    apiKey: API_KEY,
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  instanceId = created.body.instance.id;
});

after(async () => {
  await app.close();
  await new Promise<void>((resolve) => stubServer.close(() => resolve()));
});

beforeEach(() => {
  stub.items = [];
  stub.requests.length = 0;
});

test("users and favourites sync become a reviewable artist candidate", async () => {
  stub.items = [
    track("track-1", "First song", { mbid: ARTIST, name: "Artist" }, {
      trackArtistMbid: "77777777-7777-7777-7777-777777777777",
    }),
    track("track-2", "Second song", { mbid: ARTIST, name: "Artist" }, {
      trackArtistMbid: "77777777-7777-7777-7777-777777777777",
    }),
    {
      Id: "album-1",
      Name: "Album",
      Type: "MusicAlbum",
      AlbumArtists: [{ Id: "artist-item", Name: "Artist" }],
      ProviderIds: { MusicBrainzAlbumArtist: ARTIST },
    },
  ];

  const users = await callJson(app, `/api/integrations/${instanceId}/users`);
  assert.equal(users.status, 200, JSON.stringify(users.body));
  assert.deepEqual(users.body, { users: [{ id: USER_ID, name: "Ada" }] });

  const synced = await postJson(
    app,
    `/api/integrations/${instanceId}/favourites/sync`,
    { userId: USER_ID },
  );
  assert.equal(synced.status, 200, JSON.stringify(synced.body));
  assert.equal(synced.body.sync.considered, 3);
  assert.equal(synced.body.sync.candidates, 1);
  assert.equal(synced.body.sync.pending, 1);
  assert.equal(synced.body.sync.evidence, 3);

  const inbox = await callJson(app, "/api/taste/inbox");
  assert.equal(inbox.status, 200, JSON.stringify(inbox.body));
  assert.equal(inbox.body.candidates.length, 1);
  const candidate = inbox.body.candidates[0];
  assert.equal(candidate.mbid, ARTIST);
  assert.equal(candidate.subjectId, ARTIST);
  assert.equal(candidate.mediaType, "music");
  assert.equal(candidate.subjectKind, "artist");
  assert.equal(candidate.provider, "musicbrainz");
  assert.equal(candidate.relation, "new");
  assert.equal(candidate.status, "pending");
  assert.equal(candidate.evidence.length, 3);

  const accepted = await postJson(
    app,
    `/api/taste/inbox/${candidate.id}/accept`,
    {},
  );
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.equal(accepted.body.candidate.status, "accepted");
  assert.equal(accepted.body.changed, true);
  assert.equal(accepted.body.counts.accepted, 1);

  const taste = await callJson(app, "/api/taste");
  assert.equal(taste.status, 200, JSON.stringify(taste.body));
  assert.deepEqual(
    taste.body.seedArtists.map((entry: { mbid: string }) => entry.mbid),
    [ARTIST],
  );

  // The same hearts do not create a second candidate or undo the acceptance.
  const again = await postJson(
    app,
    `/api/integrations/${instanceId}/favourites/sync`,
    { userId: USER_ID },
  );
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(again.body.sync.accepted, 1);
  assert.equal(again.body.sync.pending, 0);

  const pending = await callJson(app, "/api/taste/inbox?status=pending");
  assert.equal(pending.body.candidates.length, 0);
});

test("a rejection survives the next sync and a dry run writes nothing", async () => {
  stub.items = [track("track-reject", "Reject me", { mbid: OTHER_ARTIST, name: "Other" })];

  const first = await postJson(
    app,
    `/api/integrations/${instanceId}/favourites/sync`,
    { userId: USER_ID },
  );
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.sync.pending, 1);

  const inbox = await callJson(app, "/api/taste/inbox?status=pending");
  const candidate = inbox.body.candidates.find(
    (entry: { mbid: string }) => entry.mbid === OTHER_ARTIST,
  );
  assert.ok(candidate);

  const rejected = await postJson(
    app,
    `/api/taste/inbox/${candidate.id}/reject`,
    {},
  );
  assert.equal(rejected.status, 200, JSON.stringify(rejected.body));
  assert.equal(rejected.body.candidate.status, "rejected");

  const repeated = await postJson(
    app,
    `/api/integrations/${instanceId}/favourites/sync`,
    { userId: USER_ID },
  );
  assert.equal(repeated.status, 200, JSON.stringify(repeated.body));
  assert.equal(repeated.body.sync.rejected, 1);
  assert.equal(repeated.body.sync.pending, 0);

  stub.items = [track("track-dry", "Dry run", { mbid: THIRD_ARTIST, name: "Third" })];
  const dry = await postJson(
    app,
    `/api/integrations/${instanceId}/favourites/sync`,
    { userId: USER_ID, dryRun: true },
  );
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.equal(dry.body.sync.dryRun, true);
  assert.equal(dry.body.sync.pending, 1);

  const afterDry = await callJson(app, "/api/taste/inbox?status=pending");
  assert.equal(afterDry.body.candidates.length, 0, "the dry run wrote no candidate");
});

test("the inbox refuses an unknown status and a missing user id", async () => {
  const badStatus = await callJson(app, "/api/taste/inbox?status=wrong");
  assert.equal(badStatus.status, 400, JSON.stringify(badStatus.body));
  assert.match(String(badStatus.body.error.message), /status must be one of/);

  const badMediaType = await callJson(app, "/api/taste/inbox?mediaType=book");
  assert.equal(badMediaType.status, 400, JSON.stringify(badMediaType.body));
  assert.match(String(badMediaType.body.error.message), /mediaType/);

  const ambiguous = await callJson(app, "/api/taste/inbox?status=pending&overlap=true");
  assert.equal(ambiguous.status, 400, JSON.stringify(ambiguous.body));
  assert.match(String(ambiguous.body.error.message), /either status or overlap/);

  const badOverlap = await callJson(app, "/api/taste/inbox?overlap=maybe");
  assert.equal(badOverlap.status, 400, JSON.stringify(badOverlap.body));

  const missingUser = await postJson(
    app,
    `/api/integrations/${instanceId}/favourites/sync`,
    {},
  );
  assert.equal(missingUser.status, 400, JSON.stringify(missingUser.body));
  assert.match(String(missingUser.body.error.message), /userId/);
});

test("movie and series favourites become their own candidates and the inbox filters them", async () => {
  stub.items = [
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
      Id: "movie-2",
      Name: "No provider id",
      Type: "Movie",
      ProviderIds: {},
    },
  ];

  const synced = await postJson(
    app,
    `/api/integrations/${instanceId}/favourites/sync`,
    { userId: USER_ID },
  );
  assert.equal(synced.status, 200, JSON.stringify(synced.body));
  assert.equal(synced.body.sync.candidates, 2);
  assert.equal(synced.body.sync.unresolved.length, 1);
  assert.equal(synced.body.sync.unresolved[0].mediaType, "movie");
  assert.equal(synced.body.sync.unresolved[0].reason, "missing-provider-id");

  app.core.writeSubjectMetadata({
    catalogKey: "movie:movie:tmdb:81234",
    mediaType: "movie", subjectKind: "movie", subjectId: "tmdb:81234",
    name: "The Quiet Signal", sortName: null, year: null, overview: null,
    provider: "tmdb", providerId: "81234",
    poster: { kind: "provider", provider: "tmdb", path: "/signal.jpg", source: "tmdb" },
    backdrop: null, details: null, artwork: [], localNfoPath: null, localArt: [], provenance: {}, state: "online",
    fetchedAt: "2026-12-12T00:00:00.000Z", updatedAt: "2026-12-12T00:00:00.000Z",
  });

  const movies = await callJson(app, "/api/taste/inbox?status=pending&mediaType=movie");
  assert.equal(movies.status, 200, JSON.stringify(movies.body));
  const movie = movies.body.candidates.find(
    (entry: { subjectId: string }) => entry.subjectId === "81234",
  );
  assert.ok(movie, "the hearted movie is a movie candidate");
  assert.equal(movie.mediaType, "movie");
  assert.equal(movie.subjectKind, "movie");
  assert.equal(movie.provider, "tmdb");
  assert.equal(movie.catalogKey, `movie:movie:tmdb:${movie.subjectId}`);
  assert.equal(movie.posterUrl, "https://image.tmdb.org/t/p/w342/signal.jpg");
  assert.equal(movie.mbid, null);
  assert.equal(movie.relation, "new");

  const accepted = await postJson(app, `/api/taste/inbox/${movie.id}/accept`, {});
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.equal(accepted.body.candidate.status, "accepted");
  assert.equal(accepted.body.candidate.relation, "accepted");

  const overlap = await callJson(app, "/api/taste/inbox?overlap=true&mediaType=movie");
  assert.equal(overlap.status, 200, JSON.stringify(overlap.body));
  assert.ok(
    overlap.body.candidates.some((entry: { subjectId: string }) => entry.subjectId === "81234"),
  );

  const tv = await callJson(app, "/api/taste/inbox?status=pending&mediaType=tv");
  assert.equal(tv.status, 200, JSON.stringify(tv.body));
  const series = tv.body.candidates.find(
    (entry: { subjectId: string }) => entry.subjectId === "7654321",
  );
  assert.ok(series, "the hearted series is a tv candidate");
  assert.equal(series.mediaType, "tv");
  assert.equal(series.subjectKind, "series");
  assert.equal(series.provider, "tvdb");
});
