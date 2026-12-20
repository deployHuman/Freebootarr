/**
 * The qBittorrent read surface over HTTP, against a local WebUI stub.
 *
 * `handleQbit` has no injectable transport — it builds `QbittorrentIntegration`
 * from the stored instance — so the seam is the instance's `baseUrl`. The stub
 * below speaks enough of the v2 API for a probe, a category list and a
 * category create; every call leaves the app as a real HTTP request through the
 * shared client.
 *
 * The interesting assertions are the ones a dashboard depends on: `created` is
 * true once and false the second time, the category list proves the create
 * landed, and none of the answers carry the stored password.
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

const USERNAME = "admin";
const PASSWORD = "qbit-e2e-password-0123456789";

interface StubState {
  readonly requests: string[];
  readonly created: string[];
  readonly categories: Record<string, { name: string; savePath: string }>;
  readonly loginAttempts: string[];
}

const stub: StubState = {
  requests: [],
  created: [],
  categories: { freebootarr: { name: "freebootarr", savePath: "/srv/downloads" } },
  loginAttempts: [],
};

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
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
  request.on("end", () => {
    const body = Buffer.concat(chunks).toString("utf8");
    stub.requests.push(`${request.method ?? "GET"} ${url.pathname}`);

    if (request.method === "POST" && url.pathname === "/api/v2/auth/login") {
      const form = new URLSearchParams(body);
      stub.loginAttempts.push(form.get("username") ?? "");
      if (form.get("username") !== USERNAME || form.get("password") !== PASSWORD) {
        response.writeHead(200, { "content-type": "text/plain" });
        response.end("Fails.");
        return;
      }
      response.writeHead(200, {
        "content-type": "text/plain",
        "set-cookie": "SID=e2e; path=/",
      });
      response.end("Ok.");
      return;
    }

    if (request.headers.cookie !== "SID=e2e") {
      response.writeHead(403, { "content-type": "text/plain" });
      response.end("Forbidden");
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/v2/app/version") {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("v5.0.0");
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/v2/app/webapiVersion") {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("2.11.2");
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/v2/torrents/categories") {
      json(response, 200, stub.categories);
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/v2/app/preferences") {
      json(response, 200, {
        save_path: "/srv/downloads",
        queueing_enabled: true,
        // Present only so the test can prove the probe never returns it.
        web_ui_password: "fixture-webui-secret",
      });
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/v2/torrents/createCategory") {
      const form = new URLSearchParams(body);
      const name = form.get("category") ?? "";
      stub.created.push(name);
      stub.categories[name] = { name, savePath: form.get("savePath") ?? "" };
      response.writeHead(200, { "content-type": "text/plain" });
      response.end();
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/v2/torrents/info") {
      json(response, 200, []);
      return;
    }

    response.writeHead(404, { "content-type": "text/plain" });
    response.end("not found");
  });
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
    setup(core) {
      // Simulate an install made before qBittorrent moved to the provider registry.
      instanceId = new core.IntegrationConfigStore().add({
        kind: "qbittorrent",
        name: "qBittorrent e2e",
        baseUrl,
        username: USERNAME,
        apiKey: PASSWORD,
      }, "test:legacy").id;
      return {};
    },
  });
});

after(async () => {
  await app.close();
  await new Promise<void>((resolve) => stubServer.close(() => resolve()));
});

test("probe reports the client's version and categories without the password", async () => {
  const probe = await callJson(app, `/api/qbit/${instanceId}/probe`);
  assert.equal(probe.status, 200, JSON.stringify(probe.body));
  assert.equal(probe.body.ok, true);
  assert.equal(probe.body.kind, "qbittorrent");
  assert.equal(probe.body.version, "v5.0.0");
  assert.equal(probe.body.apiVersion, "2.11.2");
  assert.deepEqual(probe.body.categories, ["freebootarr"]);
  assert.equal(probe.body.defaultSavePath, "/srv/downloads");
  assert.equal(probe.body.queueingEnabled, true);
  assert.equal(JSON.stringify(probe.body).includes(PASSWORD), false);
  assert.equal(JSON.stringify(probe.body).includes("fixture-webui-secret"), false);
});

test("ensure creates once and the category list proves it", async () => {
  const first = await postJson(app, `/api/qbit/${instanceId}/category/ensure`, {
    name: "e2e-category",
  });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual(first.body, {
    ok: true,
    name: "e2e-category",
    created: true,
    path: "/srv/downloads/e2e-category",
  });

  const second = await postJson(app, `/api/qbit/${instanceId}/category/ensure`, {
    name: "e2e-category",
  });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.deepEqual(second.body, {
    ok: true,
    name: "e2e-category",
    created: false,
    path: "/srv/downloads/e2e-category",
  });
  assert.deepEqual(stub.created, ["e2e-category"], "the second ensure sent no create");

  const categories = await callJson(app, `/api/qbit/${instanceId}/categories`);
  assert.equal(categories.status, 200, JSON.stringify(categories.body));
  assert.deepEqual(categories.body.categories, ["e2e-category", "freebootarr"]);

  const posted = await postJson(app, `/api/qbit/${instanceId}/categories`, {
    name: "posted-category",
  });
  assert.equal(posted.status, 200, JSON.stringify(posted.body));
  assert.equal(posted.body.created, true);

  const listed = await callJson(app, `/api/qbit/${instanceId}/categories`);
  assert.deepEqual(listed.body.categories, [
    "e2e-category",
    "freebootarr",
    "posted-category",
  ]);
});

test("the queue route reads back an empty listing with every state counted", async () => {
  const queue = await callJson(app, `/api/qbit/${instanceId}/queue?limit=5`);
  assert.equal(queue.status, 200, JSON.stringify(queue.body));
  assert.equal(queue.body.total, 0);
  assert.deepEqual(queue.body.items, []);
  const counts = Object.values(queue.body.byState as Record<string, number>);
  assert.ok(counts.length > 0);
  assert.ok(counts.every((count) => count === 0));
});

test("the integration test route dispatches to the qBittorrent probe", async () => {
  const tested = await postJson(app, `/api/integrations/${instanceId}/test`, {});
  assert.equal(tested.status, 200, JSON.stringify(tested.body));
  assert.equal(tested.body.ok, true);
  assert.equal(tested.body.kind, "qbittorrent");
  assert.equal(tested.body.version, "v5.0.0");
  assert.ok((tested.body.categoryCount as number) >= 3);
  assert.equal(JSON.stringify(tested.body).includes(PASSWORD), false);
});

test("the refusals name the missing instance, the wrong kind or the bound", async () => {
  const missing = await callJson(app, "/api/qbit/e2e-missing/probe");
  assert.equal(missing.status, 404, JSON.stringify(missing.body));
  assert.match(String(missing.body.error.message), /does not exist/);

  const jellyfin = await postJson(app, "/api/integrations", {
    kind: "jellyfin",
    name: "Jellyfin e2e",
    baseUrl: "http://127.0.0.1:1",
    apiKey: "jellyfin-key",
  });
  assert.equal(jellyfin.status, 201, JSON.stringify(jellyfin.body));

  const wrongKind = await callJson(app, `/api/qbit/${jellyfin.body.instance.id}/probe`);
  assert.equal(wrongKind.status, 400, JSON.stringify(wrongKind.body));
  assert.match(String(wrongKind.body.error.message), /this route needs qbittorrent/);

  const noName = await postJson(app, `/api/qbit/${instanceId}/category/ensure`, {});
  assert.equal(noName.status, 400, JSON.stringify(noName.body));
  assert.match(String(noName.body.error.message), /name/);

  const badLimit = await callJson(app, `/api/qbit/${instanceId}/queue?limit=0`);
  assert.equal(badLimit.status, 400, JSON.stringify(badLimit.body));
  assert.match(String(badLimit.body.error.message), /limit must be between 1 and 500/);

  const notInteger = await callJson(app, `/api/qbit/${instanceId}/queue?limit=abc`);
  assert.equal(notInteger.status, 400, JSON.stringify(notInteger.body));
  assert.match(String(notInteger.body.error.message), /limit must be an integer/);
});

test("a wrong password is an auth refusal, not a generic failure", async () => {
  const updated = await postJson(app, "/api/integrations", {
    id: instanceId,
    apiKey: "wrong-password",
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));

  const probe = await callJson(app, `/api/qbit/${instanceId}/probe`);
  assert.equal(probe.status, 401, JSON.stringify(probe.body));
  assert.equal(probe.body.error.details.kind, "auth");
  assert.match(String(probe.body.error.message), /refused the sign-in/);
  assert.equal(JSON.stringify(probe.body).includes("wrong-password"), false);
  assert.equal(JSON.stringify(probe.body).includes(PASSWORD), false);

  // The connection test reports a failed test as a 200 with `ok: false`, so a
  // form can show the diagnosis instead of an error page.
  const tested = await postJson(app, `/api/integrations/${instanceId}/test`, {});
  assert.equal(tested.status, 200, JSON.stringify(tested.body));
  assert.equal(tested.body.ok, false);
  assert.equal(tested.body.kind, "qbittorrent");
  assert.equal(tested.body.error.kind, "auth");
});
