/**
 * The media-playlist routes over HTTP, against a media-server stub.
 *
 * Pins the whole path a person uses: the implementation advertises the
 * capability, the instance can store a playlist owner, the preview is a real
 * dry run, an apply refuses without `confirm: true` and while
 * `playlists.enabled` is off, and a confirmed apply creates the playlists on
 * the server and persists the tracked rows the listing route reports.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import {
  callJson,
  patchJson,
  postJson,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

const API_KEY = "jellyfin-playlists-e2e-key-0123456789";

interface StubEntry {
  PlaylistItemId: string;
  Id: string;
  Name: string;
  Path: string;
  IndexNumber: number;
  ParentIndexNumber: number | null;
}

interface StubPlaylist {
  id: string;
  name: string;
  userId: string;
  isPublic: boolean;
  entries: StubEntry[];
}

interface StubState {
  readonly calls: string[];
  readonly playlists: Map<string, StubPlaylist>;
  readonly albums: { Id: string; Name: string; Path: string; ProviderIds: Record<string, string> }[];
  readonly tracks: { Id: string; Name: string; Path: string; IndexNumber: number }[];
  keys: string[];
}

const stub: StubState = {
  calls: [],
  playlists: new Map(),
  albums: [
    {
      Id: "album-1",
      Name: "NITROUS",
      Path: "/media/music/Don Toliver/NITROUS (2026)",
      ProviderIds: { MusicBrainzAlbum: "mbid-nitrous" },
    },
  ],
  tracks: [
    {
      Id: "track-1",
      Name: "CENTERSTAGE",
      Path: "/media/music/Don Toliver/NITROUS (2026)/01 - CENTERSTAGE.flac",
      IndexNumber: 1,
    },
    {
      Id: "track-2",
      Name: "VOGUE",
      Path: "/media/music/Don Toliver/NITROUS (2026)/02 - VOGUE.flac",
      IndexNumber: 2,
    },
  ],
  keys: [],
};

function json(response: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  });
  response.end(payload);
}

function noContent(response: http.ServerResponse): void {
  response.writeHead(204);
  response.end();
}

async function readBody(request: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString("utf8");
}

const playlistEntriesOf = (playlist: StubPlaylist) =>
  playlist.entries.map((entry) => ({ ...entry }));

const listener: http.RequestListener = (request, response) => {
  void (async () => {
    const url = new URL(request.url ?? "/", "http://localhost");
    stub.calls.push(`${request.method ?? "GET"} ${url.pathname}`);
    const emby = request.headers["x-emby-token"];
    const modern = request.headers.authorization;
    const key =
      typeof emby === "string"
        ? emby
        : typeof modern === "string" && modern.startsWith("MediaBrowser Token=")
          ? (JSON.parse(modern.slice("MediaBrowser Token=".length)) as string)
          : null;
    stub.keys.push(key ?? "");
    if (key !== API_KEY) {
      json(response, 401, { error: "refused" });
      return;
    }

    if (request.method === "GET" && url.pathname === "/Users") {
      json(response, 200, [
        { Id: "admin-id", Name: "Admin", Policy: { IsAdministrator: true } },
        { Id: "guest-id", Name: "Guest", Policy: { IsAdministrator: false } },
      ]);
      return;
    }

    if (request.method === "GET" && url.pathname === "/Items") {
      const types = url.searchParams.get("IncludeItemTypes") ?? "";
      if (types === "Playlist") {
        json(response, 200, {
          Items: [...stub.playlists.values()].map((playlist) => ({
            Id: playlist.id,
            Name: playlist.name,
            MediaType: "Audio",
            ChildCount: playlist.entries.length,
            Path: `/config/data/playlists/${playlist.id}`,
          })),
          TotalRecordCount: stub.playlists.size,
        });
        return;
      }
      if (types === "MusicAlbum") {
        const term = (url.searchParams.get("SearchTerm") ?? "").toLowerCase();
        json(response, 200, {
          Items: stub.albums.filter((album) => album.Name.toLowerCase().includes(term)),
          TotalRecordCount: 1,
        });
        return;
      }
      if (types === "Audio") {
        const parent = url.searchParams.get("ParentId");
        if (parent !== "album-1") {
          json(response, 200, { Items: [], TotalRecordCount: 0 });
          return;
        }
        json(response, 200, {
          Items: stub.tracks.map((track) => ({ ...track, ParentIndexNumber: 1 })),
          TotalRecordCount: stub.tracks.length,
        });
        return;
      }
      json(response, 200, { Items: [], TotalRecordCount: 0 });
      return;
    }

    if (request.method === "POST" && url.pathname === "/Playlists") {
      const body = JSON.parse(await readBody(request)) as {
        Name?: string;
        UserId?: string;
        IsPublic?: boolean;
        MediaType?: string;
      };
      const id = `remote-${stub.playlists.size + 1}`;
      stub.playlists.set(id, {
        id,
        name: body.Name ?? id,
        userId: body.UserId ?? "",
        isPublic: body.IsPublic === true,
        entries: [],
      });
      json(response, 200, { Id: id });
      return;
    }

    const playlistItems = /^\/Playlists\/([^/]+)\/Items$/.exec(url.pathname);
    if (playlistItems !== null) {
      const playlist = stub.playlists.get(decodeURIComponent(playlistItems[1] ?? ""));
      if (playlist === undefined) {
        json(response, 404, { error: "missing" });
        return;
      }
      if (request.method === "GET") {
        json(response, 200, {
          Items: playlistEntriesOf(playlist),
          TotalRecordCount: playlist.entries.length,
        });
        return;
      }
      if (request.method === "POST") {
        const ids = (url.searchParams.get("ids") ?? "").split(",").filter(Boolean);
        for (const id of ids) {
          const track = stub.tracks.find((entry) => entry.Id === id);
          playlist.entries.push({
            PlaylistItemId: `entry-${playlist.entries.length + 1}`,
            Id: id,
            Name: track?.Name ?? id,
            Path: track?.Path ?? "",
            IndexNumber: track?.IndexNumber ?? 0,
            ParentIndexNumber: 1,
          });
        }
        noContent(response);
        return;
      }
      if (request.method === "DELETE") {
        const entryIds = new Set(
          (url.searchParams.get("entryIds") ?? "").split(",").filter(Boolean),
        );
        playlist.entries = playlist.entries.filter((entry) => !entryIds.has(entry.PlaylistItemId));
        noContent(response);
        return;
      }
    }

    const itemDelete = /^\/Items\/([^/]+)$/.exec(url.pathname);
    if (request.method === "DELETE" && itemDelete !== null) {
      stub.playlists.delete(decodeURIComponent(itemDelete[1] ?? ""));
      noContent(response);
      return;
    }

    json(response, 404, { error: "not found" });
  })();
};

let app: E2eApp;
let stubServer: http.Server;
let baseUrl = "";

before(async () => {
  stubServer = http.createServer(listener);
  await new Promise<void>((resolve) => stubServer.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(stubServer.address() as { port: number }).port}`;
  app = await startE2eApp({
    env: { JELLYFIN_URL: "", JELLYFIN_API_KEY: "" },
  });
});

after(async () => {
  await app.close();
  await new Promise<void>((resolve) => stubServer.close(() => resolve()));
});

function seedImportedAlbum(): void {
  const database = app.core.db();
  const now = new Date().toISOString();
  database
    .prepare(
      `INSERT INTO decisions (id, at_ms, media_type, subject_kind, subject_id, subject_name, action, outcome)
       VALUES (9401, epoch_ms(?), 'music', 'release', 'deezer:1162213402', 'Don Toliver — NITROUS', 'grab', 'approved')`,
    )
    .run(now);
  app.core.insertLibraryRows(
    [
      "Don Toliver/NITROUS (2026)/01 - CENTERSTAGE.flac",
      "Don Toliver/NITROUS (2026)/02 - VOGUE.flac",
    ].map((file) => ({
      recordedAt: now,
      decidedAt: now,
      decisionId: 9401,
      origin: "import" as const,
      mediaType: "music",
      subjectKind: "release",
      subjectId: "deezer:1162213402",
      subjectName: "Don Toliver — NITROUS",
      path: `/music/${file}`,
      sizeBytes: 1024,
      placedHow: "copy",
      qualityJson: null,
      componentsJson: null,
      revisionJson: null,
      updatedAt: now,
    })),
  );
  database
    .prepare(
      `INSERT OR REPLACE INTO music_enrichment
         (catalog_key, media_type, subject_id, root, decision_id, wanted_id, status,
          attempts, next_attempt_at_ms, release_mbid, last_error, enqueued_at_ms, updated_at_ms,
          processed_at_ms, run_id, detail_json)
       VALUES ('music:release:deezer:1162213402', 'music', 'deezer:1162213402', '/music', 9401,
               NULL, 'done', 1, NULL, 'mbid-nitrous', NULL, epoch_ms(?), epoch_ms(?), epoch_ms(?), NULL, NULL)`,
    )
    .run(now, now, now);
  app.core.recordMusicDiscoveryAddition({
    decisionId: 9401,
    wantedId: "wanted-9401",
    subjectId: "deezer:1162213402",
    discoveryRunId: "run-e2e",
    importedAt: now,
  });
}

let instanceId = "";

test("the implementation list advertises playlist capability per product", async () => {
  const answer = await callJson(app, "/api/integrations/implementations");
  assert.equal(answer.status, 200);
  const byId = new Map(
    (answer.body.implementations as { id: string; capabilities: Record<string, boolean> }[]).map(
      (entry) => [entry.id, entry],
    ),
  );
  assert.equal(byId.get("jellyfin")?.capabilities.playlists, true);
  assert.equal(byId.get("emby")?.capabilities.playlists, true);
  assert.equal(byId.get("plex")?.capabilities.playlists, false);
});

test("the playlist owner is stored on the instance and the listing reports tracked state", async () => {
  seedImportedAlbum();
  await patchJson(app, "/api/settings", {
    updates: [{ key: "import.library_root", value: "/music" }],
  });
  const created = await postJson(app, "/api/integrations", {
    kind: "jellyfin",
    name: "Jellyfin",
    baseUrl,
    apiKey: API_KEY,
    playlistUserId: "Admin",
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  instanceId = created.body.instance.id as string;
  assert.equal(created.body.instance.playlistUserId, "Admin");

  const listing = await callJson(app, `/api/integrations/${instanceId}/playlists`);
  assert.equal(listing.status, 200, JSON.stringify(listing.body));
  assert.equal(listing.body.integrationId, instanceId);
  assert.equal(listing.body.playlistUserId, "Admin");
  assert.equal(listing.body.enabled, true);
  assert.equal(listing.body.capabilities.playlists, true);
  assert.deepEqual(listing.body.playlists, []);

  const cleared = await postJson(app, "/api/integrations", {
    id: instanceId,
    playlistUserId: "Guest",
  });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  assert.equal(cleared.body.instance.playlistUserId, "Guest");
});

test("sync previews by default, refuses unconfirmed applies and respects the playlists.enabled switch", async () => {
  await patchJson(app, "/api/settings", {
    updates: [{ key: "playlists.enabled", value: false }],
  });
  stub.playlists.clear();
  stub.calls.length = 0;

  const preview = await postJson(app, `/api/integrations/${instanceId}/playlists/sync`, {});
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.dryRun, true);
  assert.equal(preview.body.enabled, false);
  assert.equal(preview.body.integrations[0].ownerUserId, "guest-id");
  assert.equal(preview.body.integrations[0].ownerSource, "setting");
  assert.equal(preview.body.totals.created, 2);
  assert.equal(stub.playlists.size, 0, "a preview must not create a playlist");
  assert.equal(
    stub.calls.some((call) => call.startsWith("POST /Playlists")),
    false,
  );
  const listed = await callJson(app, `/api/integrations/${instanceId}/playlists`);
  assert.deepEqual(listed.body.playlists, []);

  const unconfirmed = await postJson(app, `/api/integrations/${instanceId}/playlists/sync`, {
    dryRun: false,
  });
  assert.equal(unconfirmed.status, 400);
  assert.equal(unconfirmed.body.error.details.code, "confirm-required");

  const disabled = await postJson(app, `/api/integrations/${instanceId}/playlists/sync`, {
    dryRun: false,
    confirm: true,
  });
  assert.equal(disabled.status, 409);
  assert.equal(disabled.body.error.details.code, "playlists-disabled");
  assert.equal(stub.playlists.size, 0);
});

test("a confirmed apply creates the playlists on the server and persists the tracked rows", async () => {
  await patchJson(app, "/api/settings", {
    updates: [{ key: "playlists.enabled", value: true }],
  });
  stub.playlists.clear();
  stub.calls.length = 0;

  const applied = await postJson(app, `/api/integrations/${instanceId}/playlists/sync`, {
    dryRun: false,
    confirm: true,
  });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.dryRun, false);
  assert.equal(applied.body.enabled, true);
  assert.equal(applied.body.integrations[0].status, "synced");
  assert.equal(applied.body.totals.created, 2);
  const monthName = new Intl.DateTimeFormat("en-US", { month: "long" }).format(new Date());
  const year = new Intl.DateTimeFormat("en-US", { year: "numeric" }).format(new Date());
  const names = [...stub.playlists.values()].map((playlist) => playlist.name).sort();
  assert.deepEqual(names, [`Discovery — ${monthName} ${year}`, "New this month"]);
  for (const playlist of stub.playlists.values()) {
    assert.deepEqual(playlist.entries.map((entry) => entry.Id), ["track-1", "track-2"]);
    assert.equal(playlist.isPublic, true);
    assert.equal(playlist.userId, "guest-id");
  }

  const listed = await callJson(app, `/api/integrations/${instanceId}/playlists`);
  assert.equal(listed.status, 200);
  assert.equal(listed.body.playlists.length, 2);
  assert.equal(
    listed.body.playlists.every((row: { itemCount: number; remotePlaylistId: string }) =>
      row.itemCount === 2 && row.remotePlaylistId.startsWith("remote-"),
    ),
    true,
  );

  stub.calls.length = 0;
  const repeat = await postJson(app, `/api/integrations/${instanceId}/playlists/sync`, {
    dryRun: false,
    confirm: true,
  });
  assert.equal(repeat.status, 200);
  assert.equal(repeat.body.totals.created, 0);
  assert.equal(repeat.body.totals.updated, 0);
  assert.equal(repeat.body.totals.unchanged, 2);
  assert.equal(stub.calls.some((call) => call.startsWith("POST /Playlists")), false);
});
