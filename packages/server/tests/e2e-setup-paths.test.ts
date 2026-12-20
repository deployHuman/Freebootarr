/**
 * The wizard's path step through the real app.
 *
 * `POST /api/setup/client-paths` has no injectable transport — it builds the
 * client from the stored provider row — so the seam is the row's `baseUrl`:
 * this spec starts a real qBittorrent stub on loopback and lets the adapter talk
 * to it. That is still the real app, router, registry and shared client; only
 * the stranger's server is a fake.
 *
 * The claims: a body without a provider id is refused by name, an unknown row is
 * a 404 and an indexer is a 400, a listing nested under one folder collapses to
 * one proposal, a path already inside the download root is reported without an
 * identity mapping, a client that refuses the credential becomes a 401, and no
 * answer ever carries the stored password. The empty and blank-root dead ends
 * each carry their own hint, because their fixes differ.
 */

import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import {
  patchJson,
  postJson,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

const USERNAME = "admin";
const PASSWORD = "setup-paths-password-0123456789";
const DOWNLOAD_ROOT = "/data/downloads";

interface PathsAnswer {
  providerId: string;
  downloadRoot: string;
  reported: string[];
  proposals: { clientPath: string; mapping: string; resolved: string }[];
  alreadyLocal: string[];
  refused: { clientPath: string; reason: string; detail: string }[];
  hint: string | null;
}

interface StubState {
  requests: string[];
  logins: string[];
  items: unknown[];
  refuseLogin: boolean;
}

const stub: StubState = { requests: [], logins: [], items: [], refuseLogin: false };

function json(response: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  });
  response.end(payload);
}

function torrent(hash: string, name: string, savePath: string): Record<string, unknown> {
  return {
    hash,
    name,
    state: "uploading",
    progress: 1,
    size: 1024,
    amount_left: 0,
    num_seeds: 1,
    num_leechs: 0,
    ratio: 1,
    save_path: savePath,
    content_path: `${savePath}/${name}`,
    tags: "",
  };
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
      stub.logins.push(form.get("password") ?? "");
      if (
        stub.refuseLogin ||
        form.get("username") !== USERNAME ||
        form.get("password") !== PASSWORD
      ) {
        response.writeHead(200, { "content-type": "text/plain" });
        response.end("Fails.");
        return;
      }
      response.writeHead(200, {
        "content-type": "text/plain",
        "set-cookie": "SID=e2e-setup-paths; path=/",
      });
      response.end("Ok.");
      return;
    }

    if (request.headers.cookie !== "SID=e2e-setup-paths") {
      response.writeHead(403, { "content-type": "text/plain" });
      response.end("Forbidden");
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/v2/app/version") {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("v5.0.0");
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/v2/torrents/info") {
      json(response, 200, stub.items);
      return;
    }

    json(response, 404, { error: "not found" });
  });
};

let app: E2eApp;
let stubServer: http.Server;
let baseUrl = "";

before(async () => {
  stubServer = http.createServer(listener);
  await new Promise<void>((resolve) => stubServer.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(stubServer.address() as { port: number }).port}`;
  app = await startE2eApp();

  const roots = await patchJson(app, "/api/settings", {
    updates: [
      { key: "import.download_root", value: DOWNLOAD_ROOT },
      { key: "import.library_root", value: "/library" },
    ],
  });
  assert.equal(roots.status, 200, JSON.stringify(roots.body));

  const created = await postJson(app, "/api/providers", {
    id: "e2e-path-client",
    kind: "download-client",
    implementation: "qbittorrent",
    name: "qBittorrent",
    enabled: true,
    settings: { baseUrl, username: USERNAME },
    secrets: { password: PASSWORD },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));

  const indexer = await postJson(app, "/api/providers", {
    id: "e2e-path-indexer",
    kind: "site",
    implementation: "torznab",
    name: "Torznab",
    enabled: true,
    settings: { baseUrl: "https://tracker.example.test" },
    secrets: { apiKey: "indexer-key-not-shared" },
  });
  assert.equal(indexer.status, 201, JSON.stringify(indexer.body));
});

after(async () => {
  await app.close();
  await new Promise<void>((resolve) => stubServer.close(() => resolve()));
});

beforeEach(() => {
  stub.requests = [];
  stub.logins = [];
  stub.items = [];
  stub.refuseLogin = false;
});

function errorMessage(body: unknown): string {
  return String((body as { error?: { message?: string } }).error?.message ?? "");
}

function assertNoPassword(body: unknown): void {
  assert.equal(
    JSON.stringify(body).includes(PASSWORD),
    false,
    "the answer carried the stored password",
  );
}

test("a body without providerId is a 400 that names the field", async () => {
  const missing = await postJson(app, "/api/setup/client-paths", {});
  assert.equal(missing.status, 400);
  assert.match(errorMessage(missing.body), /providerId/);

  const blank = await postJson(app, "/api/setup/client-paths", { providerId: "   " });
  assert.equal(blank.status, 400);
  assert.match(errorMessage(blank.body), /providerId/);

  assert.deepEqual(stub.requests, [], "a refused body never reaches the client");
  assertNoPassword(missing.body);
  assertNoPassword(blank.body);
});

test("an unknown provider is a 404", async () => {
  const response = await postJson(app, "/api/setup/client-paths", {
    providerId: "no-such-provider",
  });
  assert.equal(response.status, 404, JSON.stringify(response.body));
  assert.match(errorMessage(response.body), /no-such-provider/);
  assert.deepEqual(stub.requests, []);
});

test("an indexer is a 400 that says it needs a download client", async () => {
  const response = await postJson(app, "/api/setup/client-paths", {
    providerId: "e2e-path-indexer",
  });
  assert.equal(response.status, 400, JSON.stringify(response.body));
  assert.match(errorMessage(response.body), /download client/);
  assert.deepEqual(stub.requests, []);
});

test("a nested listing collapses to one proposal for the folder", async () => {
  stub.items = [
    torrent("a".repeat(40), "Album", "/downloads/complete/Album"),
    torrent("b".repeat(40), "Film", "/downloads/complete/Film/"),
    torrent("c".repeat(40), "Single", "/downloads/complete/Single"),
    // A job whose own save path is the folder every other job sits in: the
    // covering path is itself reported, so the three item paths collapse into it.
    torrent("d".repeat(40), "Complete", "/downloads/complete"),
  ];

  const response = await postJson(app, "/api/setup/client-paths", {
    providerId: "e2e-path-client",
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const body = response.body as PathsAnswer;

  assert.equal(body.providerId, "e2e-path-client");
  assert.equal(body.downloadRoot, DOWNLOAD_ROOT);
  assert.deepEqual(body.reported, ["/downloads/complete"]);
  assert.deepEqual(body.proposals, [
    {
      clientPath: "/downloads/complete",
      mapping: `/downloads/complete=${DOWNLOAD_ROOT}`,
      resolved: DOWNLOAD_ROOT,
    },
  ]);
  assert.deepEqual(body.alreadyLocal, []);
  assert.deepEqual(body.refused, []);
  assert.equal(body.hint, null, "a proposal needs no hint");

  assert.deepEqual(stub.logins, [PASSWORD], "the adapter signed in with the stored secret");
  assertNoPassword(response.body);
});

test("a path already inside the download root needs no mapping", async () => {
  stub.items = [
    torrent("d".repeat(40), "Local album", `${DOWNLOAD_ROOT}/Album`),
    torrent("e".repeat(40), "Local film", `${DOWNLOAD_ROOT}`),
  ];

  const response = await postJson(app, "/api/setup/client-paths", {
    providerId: "e2e-path-client",
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const body = response.body as PathsAnswer;

  assert.deepEqual(body.reported, [DOWNLOAD_ROOT]);
  assert.deepEqual(body.proposals, [], "an identity mapping is not a proposal");
  assert.deepEqual(body.alreadyLocal, [DOWNLOAD_ROOT]);
  assert.deepEqual(body.refused, []);
  assert.match(String(body.hint), /already inside import\.download_root/);
  assertNoPassword(response.body);
});

test("a client path above the download root is a mapping, not already local", async () => {
  stub.items = [torrent("7".repeat(40), "Parent", "/data")];

  const response = await postJson(app, "/api/setup/client-paths", {
    providerId: "e2e-path-client",
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const body = response.body as PathsAnswer;

  assert.deepEqual(body.reported, ["/data"]);
  assert.deepEqual(body.alreadyLocal, [], "/data is not inside /data/downloads");
  assert.deepEqual(body.proposals, [
    { clientPath: "/data", mapping: `/data=${DOWNLOAD_ROOT}`, resolved: DOWNLOAD_ROOT },
  ]);
});

test("a refused credential is a 401, not an empty listing", async () => {
  stub.items = [torrent("f".repeat(40), "Album", "/downloads/complete/Album")];
  stub.refuseLogin = true;

  const response = await postJson(app, "/api/setup/client-paths", {
    providerId: "e2e-path-client",
  });
  assert.equal(response.status, 401, JSON.stringify(response.body));
  assert.match(errorMessage(response.body), /refused the sign-in/);
  assertNoPassword(response.body);
});

test("a client with no jobs says so, and that is not a proposal", async () => {
  const response = await postJson(app, "/api/setup/client-paths", {
    providerId: "e2e-path-client",
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const body = response.body as PathsAnswer;

  assert.deepEqual(body.reported, []);
  assert.deepEqual(body.proposals, []);
  assert.match(String(body.hint), /reported no downloads/);
  assertNoPassword(response.body);
});

test("a blank download root is a hint, not a malformed client path", async () => {
  stub.items = [torrent("9".repeat(40), "Album", "/downloads/complete/Album")];
  const blanked = await patchJson(app, "/api/settings", {
    updates: [{ key: "import.download_root", value: "" }],
  });
  assert.equal(blanked.status, 200, JSON.stringify(blanked.body));

  const response = await postJson(app, "/api/setup/client-paths", {
    providerId: "e2e-path-client",
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const body = response.body as PathsAnswer;

  assert.deepEqual(body.reported, ["/downloads/complete/Album"]);
  assert.equal(body.downloadRoot, "");
  assert.deepEqual(body.proposals, []);
  assert.deepEqual(body.refused, [], "a blank root is configuration, not a bad path");
  assert.match(String(body.hint), /import\.download_root is blank/);
  assertNoPassword(response.body);
});
