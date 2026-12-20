/** The configured provider is also the qBittorrent inspector and acquisition target. */

import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";
import { callJson, deleteJson, postJson, startE2eApp, type E2eApp } from "./e2e-support.js";

const PASSWORD = "fixture-canonical-qbit-password";
const SESSION = "SID=fixture-qbit-session";
const HASH = "a".repeat(40);
const LINK = `magnet:?xt=urn:btih:${HASH}`;
const CLIENT_ID = "qbit-main";
const CATEGORY = "freebootarr";

let app: E2eApp;
let webui: http.Server;
let port = 0;
let legacyId = "";
let added: URLSearchParams | null = null;
const hits: string[] = [];

function json(response: http.ServerResponse, payload: unknown): void {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify(payload));
}

async function answer(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
  const { pathname } = new URL(request.url ?? "/", "http://localhost");
  hits.push(pathname);
  const [, prefix] = pathname.split("/");
  const endpoint = pathname.slice((prefix?.length ?? 0) + 1);
  if (prefix !== "webui" && prefix !== "legacy") {
    response.writeHead(404).end();
    return;
  }

  if (endpoint === "/api/v2/auth/login" || endpoint === "/api/v2/torrents/add") {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
    if (endpoint === "/api/v2/auth/login") {
      if (form.get("username") !== "operator" || form.get("password") !== PASSWORD) {
        response.end("Fails.");
      } else {
        response.writeHead(200, { "set-cookie": `${SESSION}; path=/` }).end("Ok.");
      }
      return;
    }
    if (request.headers.cookie === SESSION) {
      added = form;
      response.end("Ok.");
    } else {
      response.writeHead(403).end();
    }
    return;
  }

  if (request.headers.cookie !== SESSION) {
    response.writeHead(403).end();
    return;
  }
  switch (endpoint) {
    case "/api/v2/app/version":
      response.end("v5.1.0");
      break;
    case "/api/v2/app/webapiVersion":
      response.end("2.11.4");
      break;
    case "/api/v2/app/preferences":
      json(response, { save_path: "/downloads", queueing_enabled: true, web_ui_password: PASSWORD });
      break;
    case "/api/v2/torrents/categories": {
      const name = prefix === "legacy" ? "legacy-category" : CATEGORY;
      json(response, { [name]: { name } });
      break;
    }
    case "/api/v2/torrents/info":
      json(response, added === null ? [] : [
        { hash: HASH, name: "Fixture torrent", state: "queuedDL", progress: 0, size: 4096 },
      ]);
      break;
    default:
      response.writeHead(404).end();
  }
}

before(async () => {
  webui = http.createServer((request, response) => {
    void answer(request, response).catch(() => response.destroy());
  });
  await new Promise<void>((resolve) => webui.listen(0, "127.0.0.1", resolve));
  const address = webui.address();
  assert.ok(address !== null && typeof address !== "string");
  port = address.port;
  app = await startE2eApp({
    setup(core) {
      legacyId = new core.IntegrationConfigStore().add({
        kind: "qbittorrent",
        name: "Old connection",
        username: "operator",
        apiKey: PASSWORD,
        baseUrl: `http://127.0.0.1:${port}/legacy`,
      }, "fixture:legacy").id;
      return {};
    },
  });
});

after(async () => {
  await app.close();
  await new Promise<void>((resolve) => webui.close(() => resolve()));
});

function createProvider(id: string) {
  return postJson(app, "/api/providers", {
    id,
    kind: "download-client",
    implementation: "qbittorrent",
    name: "Download client",
    settings: { baseUrl: "http://127.0.0.1/webui", port, username: "operator", category: CATEGORY },
    secrets: { password: PASSWORD },
  });
}

function qbit(id: string, action: string) {
  return callJson(app, `/api/qbit/${encodeURIComponent(id)}/${action}`);
}

function assertNoCredential(value: unknown): void {
  const json = JSON.stringify(value);
  assert.equal(json.includes(PASSWORD), false);
  assert.equal(json.includes(SESSION), false);
  assert.equal(json.includes("web_ui_password"), false);
}

test("configure once, test, inspect and grab using the same provider ID", async () => {
  const created = await createProvider(CLIENT_ID);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assertNoCredential(created.body);
  const testResult = await postJson(app, `/api/providers/${CLIENT_ID}/test`, {});
  assert.equal(testResult.status, 200);
  assert.equal(testResult.body.result.ok, true, JSON.stringify(testResult.body));
  assertNoCredential(testResult.body);

  const inspection = await qbit(CLIENT_ID, "probe");
  assert.equal(inspection.status, 200, JSON.stringify(inspection.body));
  assert.deepEqual(inspection.body.categories, [CATEGORY]);
  assert.equal(inspection.body.defaultSavePath, "/downloads");
  assertNoCredential(inspection.body);

  const list = await callJson(app, "/api/acquisition/clients");
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.clients.map((client: { id: string }) => client.id), [CLIENT_ID]);
  const grabbed = await postJson(app, "/api/acquisition/grab", {
    clientId: CLIENT_ID,
    release: { id: "fixture-release", link: LINK, title: "Fixture torrent", protocol: "torrent" },
  });
  assert.equal(grabbed.status, 201, JSON.stringify(grabbed.body));
  assert.equal(grabbed.body.grab.clientId, CLIENT_ID);
  assert.equal(grabbed.body.grab.state, "sent");
  assert.equal(added?.get("urls"), LINK);
  assert.equal(added?.get("category"), CATEGORY);
  assertNoCredential(grabbed.body);

  const queue = await qbit(CLIENT_ID, "queue");
  assert.equal(queue.status, 200);
  assert.equal(queue.body.items[0].state, "queued");
  assertNoCredential(queue.body);
});

test("legacy adds create providers; pre-existing collisions require explicit selection", async () => {
  const created = await postJson(app, "/api/integrations", {
    kind: "qbittorrent",
    name: "Added through legacy API",
    username: "operator",
    apiKey: PASSWORD,
    baseUrl: `http://127.0.0.1:${port}/webui`,
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const instance = created.body.instance as { id: string; providerId: string };
  assert.equal(instance.id, `provider:${instance.providerId}`);
  assertNoCredential(created.body);

  const listing = await callJson(app, "/api/integrations");
  const projected = listing.body.instances.find((entry: { id: string }) => entry.id === instance.id);
  assert.equal(projected.providerId, instance.providerId);
  assertNoCredential(listing.body);
  const testResult = await postJson(app, `/api/integrations/${encodeURIComponent(instance.id)}/test`, {});
  assert.equal(testResult.status, 200);
  assert.equal(testResult.body.ok, true);
  const update = await postJson(app, "/api/integrations", { id: instance.id, category: "changed" });
  assert.equal(update.status, 200);
  const same = await callJson(app, `/api/providers/${instance.providerId}`);
  assert.equal(same.body.provider.settings.category, "changed");
  const removed = await deleteJson(app, `/api/integrations/${encodeURIComponent(instance.id)}`);
  assert.equal(removed.status, 200);
  const tombstone = await callJson(app, `/api/providers/${instance.providerId}`);
  assert.equal(tombstone.body.provider.archived, true);
  assert.equal((await qbit(instance.id, "probe")).status, 404);

  const collision = await createProvider(legacyId);
  assert.equal(collision.status, 201);
  const before = hits.length;
  const ambiguous = await qbit(legacyId, "categories");
  assert.equal(ambiguous.status, 409);
  assert.equal(hits.length, before, "an ambiguous request does not reach either client");
  const fromOld = await qbit(`legacy:${legacyId}`, "categories");
  const fromNew = await qbit(`provider:${legacyId}`, "categories");
  assert.deepEqual(fromOld.body.categories, ["legacy-category"]);
  assert.deepEqual(fromNew.body.categories, [CATEGORY]);
});
