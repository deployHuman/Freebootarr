/**
 * The MusicBrainz-tenant report over HTTP, against a local Jellyfin stub.
 *
 * The router builds its own descriptor client, so the seam from the route's side
 * is the base URL: a real HTTP stub on loopback and a stored instance pointing at
 * it. Three shapes are pinned, because they are different answers:
 *
 * - a server whose library enables a MusicBrainz fetcher is `uses`;
 * - a server that answers and enables none is `does-not-use`, even though
 *   Jellyfin's built-in MusicBrainz plugin is always listed and `MetadataFetcherOrder`
 *   still names it;
 * - a server that refuses the optional reads is `unknown` with its reason —
 *   never "no", and never a failed request, because the report only explains a
 *   shared rate limit.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import {
  callJson,
  postJson,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

const API_KEY = "jellyfin-tenant-key-0123456789";

/** What the stub answers for the two optional reads; flipped per test. */
type Mode = "uses" | "none" | "silent";
let mode: Mode = "uses";

const PLUGINS_BUILT_IN = [
  { Name: "MusicBrainz", Status: "Active", CanUninstall: false },
  { Name: "TheAudioDB", Status: "Active", CanUninstall: false },
];
const LIBRARIES_USES = [
  {
    Name: "Music",
    LibraryOptions: {
      TypeOptions: [
        {
          Type: "MusicArtist",
          MetadataFetchers: ["MusicBrainz"],
          MetadataFetcherOrder: ["MusicBrainz", "TheAudioDB"],
        },
      ],
    },
  },
];
const LIBRARIES_NONE = [
  {
    Name: "Music",
    LibraryOptions: {
      TypeOptions: [
        {
          Type: "MusicArtist",
          MetadataFetchers: ["TheAudioDB"],
          MetadataFetcherOrder: ["TheAudioDB", "MusicBrainz"],
        },
        {
          Type: "MusicAlbum",
          MetadataFetchers: [],
          MetadataFetcherOrder: ["MusicBrainz", "TheAudioDB"],
        },
      ],
    },
  },
];

function json(response: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  });
  response.end(payload);
}

const listener: http.RequestListener = (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  // The Jellyfin family sends `Authorization: MediaBrowser Token="…"`; Emby also
  // documents `X-Emby-Token`. Accept either, so the stub tests the route rather
  // than one header's spelling.
  const authorized =
    request.headers.authorization === `MediaBrowser Token=${JSON.stringify(API_KEY)}` ||
    request.headers["x-emby-token"] === API_KEY;

  if (!authorized) {
    json(response, 401, { error: "refused" });
    return;
  }
  if (request.method === "GET" && url.pathname === "/System/Info") {
    json(response, 200, { ServerName: "jellyfin-tenant", Version: "10.10.0" });
    return;
  }
  if (request.method === "GET" && url.pathname === "/Plugins") {
    if (mode === "silent") return json(response, 404, { error: "not found" });
    json(response, 200, PLUGINS_BUILT_IN);
    return;
  }
  if (request.method === "GET" && url.pathname === "/Library/VirtualFolders") {
    if (mode === "silent") return json(response, 404, { error: "not found" });
    json(response, 200, mode === "uses" ? LIBRARIES_USES : LIBRARIES_NONE);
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
  app = await startE2eApp({
    env: { JELLYFIN_URL: "", JELLYFIN_API_KEY: "" },
  });
  const created = await postJson(app, "/api/integrations", {
    kind: "jellyfin",
    name: "Tenant Jellyfin",
    baseUrl,
    apiKey: API_KEY,
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  instanceId = (created.body as { instance: { id: string } }).instance.id;
});

after(async () => {
  await app.close();
  await new Promise<void>((resolve) => stubServer.close(() => resolve()));
});

test("a server whose library enables MusicBrainz is reported as a tenant", async () => {
  mode = "uses";
  const answer = await callJson(app, `/api/integrations/${instanceId}/musicbrainz-tenant`);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.deepEqual(answer.body, {
    tenant: { verdict: "uses", plugins: [], libraries: ["Music"] },
  });
});

test("a built-in plugin and fetcher order alone are not a tenant", async () => {
  mode = "none";
  const answer = await callJson(app, `/api/integrations/${instanceId}/musicbrainz-tenant`);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.deepEqual(answer.body, {
    tenant: { verdict: "does-not-use", plugins: [], libraries: [] },
  });
});

test("a refused configuration read is unknown with a reason, not a failed request", async () => {
  mode = "silent";
  const answer = await callJson(app, `/api/integrations/${instanceId}/musicbrainz-tenant`);
  assert.equal(answer.status, 200, "advice must not turn a page into an error");
  const body = answer.body as { tenant: { verdict: string; reason?: string } };
  assert.equal(body.tenant.verdict, "unknown");
  assert.match(body.tenant.reason ?? "", /did not answer|plugin|library/i);
});

test("the report is a read", async () => {
  const answer = await postJson(app, `/api/integrations/${instanceId}/musicbrainz-tenant`, {});
  assert.equal(answer.status, 405);
});
