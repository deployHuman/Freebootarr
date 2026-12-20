/**
 * The *arr import through the real app: a fake Sonarr on loopback, the real
 * reader, the real planner and the real provider/settings writes.
 *
 * The fake server is a recorded shape, not a mock of the route: the app opens a
 * socket, sends `X-Api-Key`, reads the resources and stores rows in its own
 * SQLite file. The second apply is the idempotence proof; the preview is the
 * no-write proof.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";

import { callJson, patchJson, postJson, settingValue, startE2eApp, type E2eApp } from "./e2e-support.js";

interface FakeAnswer {
  readonly status?: number;
  readonly body: unknown;
}

function listen(server: Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

let fake: Server;
let fakeBase = "";
let app: E2eApp;
let wrongKey = false;

before(async () => {
  fake = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const key = request.headers["x-api-key"];
    const authorized = key === "abc";

    const send = (answer: FakeAnswer): void => {
      const body = JSON.stringify(answer.body);
      response.writeHead(answer.status ?? 200, {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(body),
      });
      response.end(body);
    };

    if (url.pathname === "/initialize.json") {
      // A sign-in-required app is a different path; the default is the easy one.
      send(
        wrongKey
          ? { status: 401, body: { message: "login" } }
          : { body: { apiKey: "abc", apiRoot: "/api/v3", version: "4.0.14", instanceName: "Sonarr" } },
      );
      return;
    }
    if (!authorized) {
      send({ status: 401, body: { message: "unauthorized" } });
      return;
    }
    switch (url.pathname) {
      case "/api/v3/system/status":
        send({ body: { appName: "Sonarr", version: "4.0.14", instanceName: "Sonarr" } });
        return;
      case "/api/v3/rootfolder":
        send({ body: [{ id: 1, path: "/tmp", accessible: true }] });
        return;
      case "/api/v3/downloadclient":
        send({
          body: [
            {
              id: 1,
              name: "qBittorrent",
              implementation: "QBittorrent",
              enable: true,
              protocol: "torrent",
              fields: [
                { name: "host", value: "127.0.0.1" },
                { name: "port", value: 9999 },
                { name: "useSsl", value: false },
                { name: "username", value: "admin" },
                { name: "password", value: "********" },
                { name: "tvCategory", value: "tv" },
              ],
            },
          ],
        });
        return;
      case "/api/v3/indexer":
        send({
          body: [
            {
              id: 3,
              name: "Tracker",
              implementation: "Torznab",
              enableRss: true,
              protocol: "torrent",
              fields: [
                { name: "baseUrl", value: "http://127.0.0.1:9999" },
                { name: "apiPath", value: "/api" },
                { name: "apiKey", value: "********" },
              ],
            },
          ],
        });
        return;
      case "/api/v3/remotepathmapping":
        send({ body: [] });
        return;
      default:
        send({ status: 404, body: { message: "not found" } });
    }
  });
  fakeBase = await listen(fake);
  app = await startE2eApp({
    app: {
      setup: {
        // The fake app reports /tmp; the real listing may not mount it in every
        // environment, so the test pins the candidate set instead of the host.
        arrImport: { roots: async () => [{ path: "/tmp", writable: true }] },
      },
    },
  });
});

after(async () => {
  await app.close();
  await close(fake);
});

interface PreviewBody {
  readonly dryRun: boolean;
  readonly app: { readonly keySource: string; readonly appName: string };
  readonly plan: {
    readonly roots: readonly { key: string; to: string; action: string }[];
    readonly clients: readonly { key: string; action: string; needs: readonly string[]; providerId: string }[];
    readonly indexers: readonly {
      key: string;
      action: string;
      needs: readonly string[];
      implementation: string | null;
      definitionId: string | null;
      viaProwlarr: boolean;
    }[];
    readonly needs: readonly { itemKey: string | null; field: string | null }[];
  };
  readonly result: null;
}

test("a preview reads the app, finds the root and names the masked secrets", async () => {
  const response = await postJson(app, "/api/setup/import/arr", {
    kind: "sonarr",
    baseUrl: fakeBase,
    dryRun: true,
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const body = response.body as PreviewBody;

  assert.equal(body.dryRun, true);
  assert.equal(body.app.appName, "Sonarr");
  assert.equal(body.app.keySource, "initialize");
  assert.equal(body.result, null);
  assert.equal(body.plan.roots[0]?.key, "media.tv.library_root");
  assert.equal(body.plan.roots[0]?.to, "/tmp");
  assert.equal(body.plan.roots[0]?.action, "set");

  const client = body.plan.clients[0];
  assert.equal(client?.action, "skip");
  assert.deepEqual(client?.needs, ["password"]);
  const indexer = body.plan.indexers[0];
  assert.equal(indexer?.action, "create-disabled");
  assert.deepEqual(indexer?.needs, ["apiKey"]);
  assert.ok(body.plan.needs.some((need) => need.field === "password"));
});

test("a preview writes no setting and no provider row", async () => {
  const settings = await callJson(app, "/api/settings");
  assert.equal(settingValue(settings.body, "media.tv.library_root"), "");

  const providers = await callJson(app, "/api/providers");
  assert.deepEqual((providers.body as { providers: unknown[] }).providers, []);
});

test("an applied import writes the root, enables the client and creates the indexer disabled", async () => {
  const response = await postJson(app, "/api/setup/import/arr", {
    kind: "sonarr",
    baseUrl: fakeBase,
    dryRun: false,
    secrets: { "sonarr:downloadClient:1": { password: "s3cret" } },
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const body = response.body as {
    result: { counts: Record<string, number>; items: { result: string }[] };
  };
  assert.equal(body.result.counts.set, 1);
  assert.equal(body.result.counts.created, 2);
  assert.ok(body.result.items.every((item) => item.result !== "failed"));

  const settings = await callJson(app, "/api/settings");
  assert.equal(settingValue(settings.body, "media.tv.library_root"), "/tmp");

  const providers = await callJson(app, "/api/providers");
  const rows = (providers.body as {
    providers: { implementation: string; enabled: boolean; secrets: Record<string, string> }[];
  }).providers;
  const client = rows.find((row) => row.implementation === "qbittorrent");
  assert.ok(client);
  assert.equal(client.enabled, true);
  assert.ok(client.secrets.password, "the response carries a mask, not the value");
  assert.notEqual(client.secrets.password, "s3cret");
  const indexer = rows.find((row) => row.implementation === "torznab");
  assert.ok(indexer);
  assert.equal(indexer.enabled, false);

  const setup = await callJson(app, "/api/setup");
  const checks = (setup.body as { checks: { id: string; ok: boolean }[] }).checks;
  assert.equal(checks.find((check) => check.id === "provider")?.ok, true);
  // The indexer is disabled until its masked key is supplied.
  assert.equal(checks.find((check) => check.id === "site")?.ok, false);
});

test("the same import twice creates nothing the second time", async () => {
  const before = await callJson(app, "/api/providers");
  const count = (before.body as { providers: unknown[] }).providers.length;

  const response = await postJson(app, "/api/setup/import/arr", {
    kind: "sonarr",
    baseUrl: fakeBase,
    dryRun: false,
    secrets: { "sonarr:downloadClient:1": { password: "s3cret" } },
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const result = (response.body as { result: { counts: Record<string, number> } }).result;
  assert.equal(result.counts.created, 0);
  assert.equal(result.counts.already, 2);

  const after = await callJson(app, "/api/providers");
  assert.equal((after.body as { providers: unknown[] }).providers.length, count);
});

test("a wrong key is a typed refusal and writes nothing", async () => {
  const response = await postJson(app, "/api/setup/import/arr", {
    kind: "sonarr",
    baseUrl: fakeBase,
    apiKey: "wrong",
    dryRun: true,
  });
  assert.equal(response.status, 422, JSON.stringify(response.body));
  assert.equal((response.body as { error: { details: { code: string } } }).error.details.code, "key-refused");

  const providers = await callJson(app, "/api/providers");
  assert.equal((providers.body as { providers: unknown[] }).providers.length, 2);
});

test("a public address and a missing dryRun are refused before any request", async () => {
  const publicAddress = await postJson(app, "/api/setup/import/arr", {
    kind: "sonarr",
    baseUrl: "http://8.8.8.8:8989",
    dryRun: true,
  });
  assert.equal(publicAddress.status, 400);
  assert.equal((publicAddress.body as { error: { details: { code: string } } }).error.details.code, "invalid-target");

  const missing = await postJson(app, "/api/setup/import/arr", {
    kind: "sonarr",
    baseUrl: fakeBase,
  });
  assert.equal(missing.status, 400);
});

test("a sign-in-required app asks for a key instead of reading one", async () => {
  wrongKey = true;
  const response = await postJson(app, "/api/setup/import/arr", {
    kind: "sonarr",
    baseUrl: fakeBase,
    dryRun: true,
  });
  wrongKey = false;
  assert.equal(response.status, 422, JSON.stringify(response.body));
  const error = (response.body as { error: { details: { code: string; needsKey?: boolean } } }).error;
  assert.equal(error.details.code, "key-required");
  assert.equal(error.details.needsKey, true);
});

test("the route is a POST", async () => {
  const response = await callJson(app, "/api/setup/import/arr");
  assert.equal(response.status, 405);
});

test("a root the folders step already holds is kept, not overwritten", async () => {
  const written = await patchJson(app, "/api/settings", {
    updates: [{ key: "media.tv.library_root", value: "/elsewhere" }],
  });
  assert.equal(written.status, 200, JSON.stringify(written.body));

  const response = await postJson(app, "/api/setup/import/arr", {
    kind: "sonarr",
    baseUrl: fakeBase,
    dryRun: true,
  });
  const body = response.body as PreviewBody;
  const root = body.plan.roots[0];
  assert.equal(root?.action, "conflict");

  const applied = await postJson(app, "/api/setup/import/arr", {
    kind: "sonarr",
    baseUrl: fakeBase,
    dryRun: false,
    secrets: { "sonarr:downloadClient:1": { password: "s3cret" } },
    rootChoices: { "media.tv.library_root": "/elsewhere" },
  });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  const settings = await callJson(app, "/api/settings");
  assert.equal(settingValue(settings.body, "media.tv.library_root"), "/elsewhere");
});

test("a Prowlarr indexer this build knows becomes a direct site, and its login is collected", async () => {
  const prowlarr = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const answer = (body: unknown, status = 200): void => {
      const text = JSON.stringify(body);
      response.writeHead(status, {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(text),
      });
      response.end(text);
    };
    if (url.pathname === "/initialize.json") {
      answer({ apiKey: "abc", apiRoot: "/api/v1", version: "1.0.0", instanceName: "Prowlarr" });
      return;
    }
    if (request.headers["x-api-key"] !== "abc") {
      answer({ message: "unauthorized" }, 401);
      return;
    }
    switch (url.pathname) {
      case "/api/v1/system/status":
        answer({ appName: "Prowlarr", version: "1.0.0", instanceName: "Prowlarr" });
        return;
      case "/api/v1/downloadclient":
      case "/api/v1/applications":
        answer([]);
        return;
      case "/api/v1/indexer":
        answer([
          {
            id: 7,
            name: "TorrentLeech",
            implementation: "TorrentLeech",
            implementationName: "TorrentLeech",
            definitionName: "torrentleech",
            enable: true,
            protocol: "torrent",
            privacy: "private",
            fields: [],
          },
        ]);
        return;
      default:
        answer({ message: "not found" }, 404);
    }
  });
  const prowlarrBase = await listen(prowlarr);
  try {
    const preview = await postJson(app, "/api/setup/import/arr", {
      kind: "prowlarr",
      baseUrl: prowlarrBase,
      apiKey: "abc",
      dryRun: true,
    });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    const body = preview.body as PreviewBody;
    const indexer = body.plan.indexers[0];
    assert.equal(indexer?.implementation, "torrentleech", "the shipped definition wins over a proxy row");
    assert.equal(indexer?.definitionId, "torrentleech");
    assert.equal(indexer?.viaProwlarr, false);
    assert.deepEqual(indexer?.needs, ["username", "password"]);

    const applied = await postJson(app, "/api/setup/import/arr", {
      kind: "prowlarr",
      baseUrl: prowlarrBase,
      apiKey: "abc",
      dryRun: false,
      secrets: { "prowlarr:indexer:7": { username: "person", password: "site-secret" } },
    });
    assert.equal(applied.status, 200, JSON.stringify(applied.body));

    const providers = await callJson(app, "/api/providers");
    const row = (providers.body as {
      providers: { implementation: string; enabled: boolean; settings: Record<string, unknown>; secrets: Record<string, string> }[];
    }).providers.find((candidate) => candidate.implementation === "torrentleech");
    assert.ok(row);
    assert.equal(row.enabled, true);
    assert.equal(row.settings.definitionId, "torrentleech");
    assert.equal(row.settings.baseUrl, undefined, "a definition row carries no tracker URL");
    assert.ok(row.secrets.username, "the response carries a mask");
    assert.notEqual(row.secrets.username, "person");
  } finally {
    await close(prowlarr);
  }
});
