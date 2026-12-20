/**
 * Media folders over HTTP: plan, preview, apply, repair and the local creator.
 *
 * A qBittorrent stub supplies folder-backed categories, a Deluge row proves
 * the path-only branch and a SABnzbd row proves the manual branch. The local
 * half creates real directories under a temporary root, so the persisted
 * effect is checked on disk rather than only in the response.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import {
  callJson,
  patchJson,
  postJson,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

const PASSWORD = "folders-e2e-password-0123456789";
const SESSION = "SID=folders-e2e";
const localRoot = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-folders-"));

const stub = {
  categories: {
    "": { name: "", savePath: "" },
    Music: { name: "Music", savePath: "/downloads/music" },
    tv: { name: "tv", savePath: "" },
  } as Record<string, { name: string; savePath: string }>,
  edits: [] as URLSearchParams[],
  creates: [] as URLSearchParams[],
};

function json(response: http.ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

async function readBody(request: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

const qbitListener: http.RequestListener = (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  void (async () => {
    const body = await readBody(request);
    if (request.method === "POST" && url.pathname === "/api/v2/auth/login") {
      const form = new URLSearchParams(body);
      if (form.get("password") !== PASSWORD) {
        response.writeHead(200, { "content-type": "text/plain" });
        response.end("Fails.");
        return;
      }
      response.writeHead(200, {
        "content-type": "text/plain",
        "set-cookie": `${SESSION}; path=/`,
      });
      response.end("Ok.");
      return;
    }
    if (request.headers.cookie !== SESSION) {
      response.writeHead(403, { "content-type": "text/plain" });
      response.end("Forbidden");
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/v2/torrents/categories") {
      json(response, 200, stub.categories);
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/v2/app/preferences") {
      json(response, 200, { save_path: "/downloads", queueing_enabled: true });
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/v2/torrents/createCategory") {
      const form = new URLSearchParams(body);
      const name = form.get("category") ?? "";
      const savePath = form.get("savePath") ?? "";
      stub.creates.push(form);
      if (name.length > 0) stub.categories[name] = { name, savePath };
      response.writeHead(200, { "content-type": "text/plain" });
      response.end();
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/v2/torrents/editCategory") {
      const form = new URLSearchParams(body);
      const name = form.get("category") ?? "";
      const savePath = form.get("savePath") ?? "";
      stub.edits.push(form);
      if (name.length > 0) stub.categories[name] = { name, savePath };
      response.writeHead(200, { "content-type": "text/plain" });
      response.end();
      return;
    }
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("not found");
  })();
};

let app: E2eApp;
let stubServer: http.Server;

before(async () => {
  fs.mkdirSync(localRoot, { recursive: true });
  stubServer = http.createServer(qbitListener);
  await new Promise<void>((resolve) => stubServer.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(stubServer.address() as { port: number }).port}`;
  app = await startE2eApp();

  const settings = await patchJson(app, "/api/settings", {
    updates: [{ key: "import.download_root", value: localRoot }],
  });
  assert.equal(settings.status, 200, JSON.stringify(settings.body));

  const qbit = await postJson(app, "/api/providers", {
    id: "qbt",
    kind: "download-client",
    implementation: "qbittorrent",
    name: "Main qBittorrent",
    settings: {
      baseUrl,
      username: "admin",
      savePath: "/downloads",
      pathMappings: [`/downloads=${localRoot}`],
    },
    secrets: { password: PASSWORD },
  });
  assert.equal(qbit.status, 201, JSON.stringify(qbit.body));

  const deluge = await postJson(app, "/api/providers", {
    id: "deluge",
    kind: "download-client",
    implementation: "deluge",
    name: "Deluge",
    settings: {
      baseUrl: "http://127.0.0.1:1",
      savePath: "/deluge",
      pathMappings: [`/deluge=${path.join(localRoot, "deluge")}`],
    },
    secrets: { password: "deluge-secret" },
  });
  assert.equal(deluge.status, 201, JSON.stringify(deluge.body));

  const sab = await postJson(app, "/api/providers", {
    id: "sab",
    kind: "download-client",
    implementation: "sabnzbd",
    name: "SABnzbd",
    settings: { baseUrl: "http://127.0.0.1:1" },
    secrets: { apiKey: "sab-key" },
  });
  assert.equal(sab.status, 201, JSON.stringify(sab.body));
});

after(async () => {
  await app.close();
  await new Promise<void>((resolve) => stubServer.close(() => resolve()));
  fs.rmSync(localRoot, { recursive: true, force: true });
});

test("a qBittorrent plan reuses an existing spelling, sees a missing folder and flags a pathless category", async () => {
  const planned = await callJson(app, "/api/providers/qbt/folders");
  assert.equal(planned.status, 200, JSON.stringify(planned.body));
  assert.equal(planned.body.mode, "categories");
  assert.equal(planned.body.basePath, "/downloads");
  assert.equal(planned.body.baseSource, "configured");
  assert.deepEqual(
    planned.body.folders.map((folder: any) => ({
      media: folder.mediaType,
      category: folder.category,
      path: folder.path,
      state: folder.state,
      existingName: folder.existingName,
      repairable: folder.repairable,
      localPath: folder.localPath,
    })),
    [
      {
        media: "music",
        category: "music",
        path: "/downloads/music",
        state: "present",
        existingName: "Music",
        repairable: false,
        localPath: path.join(localRoot, "music"),
      },
      {
        media: "movie",
        category: "movies",
        path: "/downloads/movies",
        state: "missing",
        existingName: null,
        repairable: false,
        localPath: path.join(localRoot, "movies"),
      },
      {
        media: "tv",
        category: "tv",
        path: "/downloads/tv",
        state: "no-folder",
        existingName: "tv",
        repairable: true,
        localPath: path.join(localRoot, "tv"),
      },
    ],
  );
  assert.equal(JSON.stringify(planned.body).includes(PASSWORD), false);
});

test("POST previews by default and changes neither the client nor the disk", async () => {
  const preview = await postJson(app, "/api/providers/qbt/folders", {});
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.dryRun, true);
  assert.equal(preview.body.changed, false);
  assert.deepEqual(
    preview.body.folders.map((folder: any) => [folder.mediaType, folder.clientAction, folder.localAction]),
    [
      ["music", "none", "would-create"],
      ["movie", "would-create", "would-create"],
      ["tv", "none", "would-create"],
    ],
  );
  assert.deepEqual(stub.creates, []);
  assert.deepEqual(stub.edits, []);
  assert.equal(fs.existsSync(path.join(localRoot, "movies")), false);
});

test("applying creates the missing category with its folder and the local directories", async () => {
  const applied = await postJson(app, "/api/providers/qbt/folders", { dryRun: false });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.dryRun, false);
  assert.equal(applied.body.changed, true);
  assert.equal(applied.body.created, 1);
  assert.equal(applied.body.repaired, 0);
  assert.equal(applied.body.localCreated, 3);

  assert.equal(stub.creates.length, 1);
  assert.equal(stub.creates[0]?.get("category"), "movies");
  assert.equal(stub.creates[0]?.get("savePath"), "/downloads/movies");
  assert.equal(stub.categories["Music"]?.savePath, "/downloads/music", "existing spelling untouched");
  assert.equal(stub.categories["movies"]?.savePath, "/downloads/movies");
  assert.equal(stub.categories["tv"]?.savePath, "", "a pathless category is not repaired without --repair");

  for (const folder of ["music", "movies", "tv"]) {
    assert.equal(fs.statSync(path.join(localRoot, folder)).isDirectory(), true, folder);
  }

  const events = await callJson(app, "/api/events?type=provider.folders_provisioned");
  assert.equal(events.status, 200, JSON.stringify(events.body));
  assert.equal(events.body.events.length, 1);
  assert.equal(events.body.events[0].subjectId, "qbt");
});

test("a second apply is idempotent and the same plan reports the new state", async () => {
  const again = await postJson(app, "/api/providers/qbt/folders", { dryRun: false });
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(again.body.changed, false);
  assert.equal(again.body.created, 0);
  assert.equal(again.body.localCreated, 0);

  const planned = await callJson(app, "/api/providers/qbt/folders");
  assert.deepEqual(
    planned.body.folders.map((folder: any) => [folder.mediaType, folder.state]),
    [["music", "present"], ["movie", "present"], ["tv", "no-folder"]],
  );
});

test("an explicit repair gives a pathless category its folder and never overwrites a custom path", async () => {
  const repaired = await postJson(app, "/api/providers/qbt/folders", {
    dryRun: false,
    repair: true,
  });
  assert.equal(repaired.status, 200, JSON.stringify(repaired.body));
  assert.equal(repaired.body.repaired, 1);
  assert.deepEqual(stub.edits, [
    new URLSearchParams({ category: "tv", savePath: "/downloads/tv" }),
  ]);

  stub.categories.movies = { name: "movies", savePath: "/custom/movies" };
  const customPlan = await callJson(app, "/api/providers/qbt/folders");
  const custom = customPlan.body.folders.find((folder: any) => folder.mediaType === "movie");
  assert.equal(custom.state, "different-folder");
  assert.equal(custom.existingPath, "/custom/movies");

  const untouched = await postJson(app, "/api/providers/qbt/folders", {
    dryRun: false,
    repair: true,
  });
  assert.equal(untouched.body.repaired, 0, "a custom existing folder is never rewritten");
  assert.equal(stub.categories["movies"]?.savePath, "/custom/movies");
});

test("a path-only torrent client routes grabs and creates only local folders", async () => {
  const planned = await callJson(app, "/api/providers/deluge/folders");
  assert.equal(planned.status, 200, JSON.stringify(planned.body));
  assert.equal(planned.body.mode, "paths");
  assert.equal(planned.body.basePath, "/deluge");
  assert.deepEqual(
    planned.body.folders.map((folder: any) => [folder.mediaType, folder.state, folder.path]),
    [
      ["music", "routed", "/deluge/music"],
      ["movie", "routed", "/deluge/movies"],
      ["tv", "routed", "/deluge/tv"],
    ],
  );

  const applied = await postJson(app, "/api/providers/deluge/folders", { dryRun: false });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.created, 0);
  assert.equal(applied.body.localCreated, 3);
  for (const folder of ["music", "movies", "tv"]) {
    assert.equal(
      fs.statSync(path.join(localRoot, "deluge", folder)).isDirectory(),
      true,
      folder,
    );
  }
  assert.deepEqual(stub.creates.length, 1, "no category call is made for a path-only client");
});

test("SABnzbd is reported as a manual category setup", async () => {
  const planned = await callJson(app, "/api/providers/sab/folders");
  assert.equal(planned.status, 200, JSON.stringify(planned.body));
  assert.equal(planned.body.mode, "manual");
  assert.equal(planned.body.basePath, null);
  assert.ok(
    planned.body.folders.every((folder: any) => folder.state === "manual"),
    JSON.stringify(planned.body),
  );
  assert.match(planned.body.note, /configured inside SABnzbd/);
});

test("the route refuses a missing provider, an indexer and a bad body", async () => {
  const missing = await callJson(app, "/api/providers/nope/folders");
  assert.equal(missing.status, 404);
  assert.match(missing.body.error.message, /does not exist/);

  const indexer = await postJson(app, "/api/providers", {
    id: "site",
    kind: "site",
    implementation: "torznab",
    name: "A site",
    settings: { baseUrl: "http://127.0.0.1:1" },
  });
  assert.equal(indexer.status, 201, JSON.stringify(indexer.body));
  const refused = await callJson(app, "/api/providers/site/folders");
  assert.equal(refused.status, 400);
  assert.match(refused.body.error.message, /indexer/);

  const bad = await postJson(app, "/api/providers/qbt/folders", { repair: "yes" });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error.message, /repair must be a boolean/);
});
