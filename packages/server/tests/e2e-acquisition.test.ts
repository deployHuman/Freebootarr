/**
 * The acquisition pipeline over the real app: grab in, queue and history out.
 *
 * This is the end-to-end proof the repository did not have. A `GrabManager`
 * was a tested, uncalled class; here the real `createApp` serves a grab route
 * that builds one from the real provider registry, a real qBittorrent adapter
 * sends to a local stub over real HTTP, and the persisted effect is read back
 * through the downloads routes — the same store, not the handler's return
 * value.
 *
 * `AppOptions.acquisition` and the mount line are the coordinator's (they own
 * `app.ts`), so the spec is written against that intended shape. When the
 * field is absent the routes 404; the tests then report **pending** with that
 * reason instead of pretending a missing mount passed.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(process.cwd(), ".tmp-acquisition-e2e-"));
process.env.FREEBOOTARR_STATE_DIR = stateDir;
delete process.env.OVERTURE_STATE_DIR;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("@freebootarr/core");
type AcquisitionDeps = import("../src/acquisition.js").AcquisitionDeps;

const PASSWORD = "e2e-acquisition-password-0123456789";
const CLIENT_ID = "qbt-e2e";

function magnet(character: string): string {
  return `magnet:?xt=urn:btih:${character.repeat(40)}`;
}

interface StubState {
  /** Set for one grab: the next sign-in is refused, a definite auth refusal. */
  refusing: boolean;
  /** The client received the send, but its acknowledgment did not reach us. */
  dropAnswer: boolean;
  /** Every link the adapter actually sent, so the test can prove delivery. */
  readonly added: string[];
  /** Every add form, so a test can read the category the send carried. */
  readonly adds: URLSearchParams[];
  /** Every category creation, so a test can read the save path it asked for. */
  readonly createdCategories: URLSearchParams[];
}

const stub: StubState = {
  refusing: false,
  dropAnswer: false,
  added: [],
  adds: [],
  createdCategories: [],
};

/**
 * A qBittorrent WebUI API stub. Only the three calls the send path makes are
 * answered; a login refusal is a definite refusal the manager may act on.
 */
const qbitListener: http.RequestListener = (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");

  if (request.method === "POST" && url.pathname === "/api/v2/auth/login") {
    if (stub.refusing) {
      response.writeHead(401, { "content-type": "text/plain" });
      response.end("denied");
      return;
    }
    response.writeHead(200, {
      "content-type": "text/plain",
      "set-cookie": "SID=e2e; path=/",
    });
    response.end("Ok.");
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/v2/torrents/info") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end("[]");
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/v2/torrents/categories") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({
      "": { name: "", savePath: "" },
      tv: { name: "tv", savePath: "/downloads/tv" },
    }));
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/v2/app/preferences") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ save_path: "/downloads", queueing_enabled: true }));
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/v2/torrents/createCategory") {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
    request.on("end", () => {
      stub.createdCategories.push(new URLSearchParams(Buffer.concat(chunks).toString("utf8")));
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("");
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/v2/torrents/add") {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
    request.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const form = new URLSearchParams(body);
      stub.added.push(form.get("urls") ?? "");
      stub.adds.push(form);
      if (stub.dropAnswer) {
        response.destroy();
        return;
      }
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("Ok.");
    });
    return;
  }

  response.writeHead(404, { "content-type": "text/plain" });
  response.end("not found");
};

let core: Core;
let stubServer: http.Server;
let server: http.Server;
let base = "";
let mounted = false;
let now = Date.parse("2026-12-05T09:00:00Z");

before(async () => {
  core = await import("@freebootarr/core");
  core.migrate();

  stubServer = http.createServer(qbitListener);
  await new Promise<void>((resolve) => stubServer.listen(0, "127.0.0.1", resolve));
  const stubPort = (stubServer.address() as { port: number }).port;

  const service = new core.ProviderService({ logger: core.NOOP_LOGGER });
  service.create({
    id: CLIENT_ID,
    kind: "download-client",
    implementation: "qbittorrent",
    name: "e2e qBittorrent",
    settings: {
      baseUrl: `http://127.0.0.1:${stubPort}`,
      username: "admin",
      category: "tv",
    },
    secrets: { password: PASSWORD },
  });

  const { grabStore } = await import("../src/downloads.js");
  const deps: AcquisitionDeps = { store: grabStore(), service, now: () => now };

  const { createApp } = await import("../src/app.js");
  const app = createApp({ uiDir: null, acquisition: deps });
  server = http.createServer((request, response) => {
    void app(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  const probe = await fetch(`${base}/api/acquisition/clients`);
  mounted = probe.status !== 404;
  await probe.arrayBuffer();
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await new Promise<void>((resolve) => stubServer.close(() => resolve()));
  core.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

interface Reply {
  status: number;
  data: any;
  text: string;
}

async function call(route: string, init?: RequestInit): Promise<Reply> {
  const response = await fetch(`${base}${route}`, init);
  const text = await response.text();
  return {
    status: response.status,
    data: text === "" ? null : (JSON.parse(text) as unknown),
    text,
  };
}

function post(route: string, body: unknown): Promise<Reply> {
  return call(route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

interface Skippable {
  skip(message?: string): void;
}

/**
 * The mount is the coordinator's edit to a contended file. Until it lands the
 * routes answer 404, and a red suite would say "the composition is broken"
 * when the truth is "the registration is pending"; the report says which.
 */
function pendingMount(t: Skippable): boolean {
  if (mounted) return false;
  t.skip(
    "app.ts does not mount /api/acquisition yet (AppOptions.acquisition is the coordinator's registration)",
  );
  return true;
}

test("the configured client is visible, and no secret comes with it", async (t) => {
  if (pendingMount(t)) return;

  const reply = await call("/api/acquisition/clients");
  assert.equal(reply.status, 200);

  const client = reply.data.clients.find((entry: { id: string }) => entry.id === CLIENT_ID);
  assert.ok(client, "the client created through the registry must be the one the route resolves");
  assert.equal(client.available, true);
  assert.equal(client.implementation, "qbittorrent");

  assert.equal(reply.text.includes(PASSWORD), false, "a stored secret never leaves the server");
  assert.equal(reply.text.includes("baseUrl"), false);
});

test("a grab reaches the client, then the queue and the detail route show it", async (t) => {
  if (pendingMount(t)) return;

  const link = magnet("a");
  const reply = await post("/api/acquisition/grab", {
    release: {
      id: "rel-e2e-ok",
      title: "E2E Release",
      link,
      protocol: "torrent",
      sizeBytes: 4096,
    },
    clientId: CLIENT_ID,
  });

  assert.equal(reply.status, 201);
  assert.equal(reply.data.grab.releaseId, "rel-e2e-ok");
  assert.equal(reply.data.grab.state, "sent");
  assert.equal(reply.data.grab.clientId, CLIENT_ID);
  assert.equal(reply.data.grab.attempts, 1);
  assert.equal(reply.text.includes(link), false, "the link is never echoed");
  assert.equal(reply.text.includes("btih"), false);

  assert.ok(
    stub.added.includes(link),
    "the client received the link the API never echoes — the grab really left the process",
  );

  // The persisted effect, read back through another route: the queue reads the
  // store the manager wrote, not anything the grab handler returned.
  const queue = await call("/api/downloads/queue");
  assert.equal(queue.status, 200);
  const row = queue.data.grabs.find(
    (grab: { releaseId: string }) => grab.releaseId === "rel-e2e-ok",
  );
  assert.ok(row, "a sent grab is in flight");
  assert.equal(row.clientId, CLIENT_ID);
  assert.equal(row.state, "sent");

  const detail = await call(`/api/downloads/${String(row.id)}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.data.chain.length, 1, "one attempt was made");
  assert.equal(detail.data.chain[0].clientId, CLIENT_ID);
  assert.equal(detail.data.chain[0].state, "resolved");
  assert.equal(detail.data.chain[0].current, true);
  assert.equal(detail.text.includes("btih"), false);
});

test("a refused send lands in history with its attempt chain and reason", async (t) => {
  if (pendingMount(t)) return;

  const link = magnet("b");
  stub.refusing = true;
  let reply: Reply;
  try {
    reply = await post("/api/acquisition/grab", {
      release: {
        id: "rel-e2e-refused",
        title: "E2E Refused",
        link,
        protocol: "torrent",
      },
    });
  } finally {
    stub.refusing = false;
    // Independent release scenarios below run after the shared client backoff.
    now += core.CONFIG.grab.restBaseMs.default;
  }

  // A refused send is a recorded outcome, not a 5xx: the request was well formed
  // and the client answered. The grab row is terminal, so it is in history.
  assert.equal(reply.status, 201);
  assert.equal(reply.data.grab.state, "failed");
  assert.equal(reply.data.grab.endReason, "send-refused:auth");
  assert.equal(reply.text.includes("btih"), false);

  const history = await call("/api/downloads/history");
  assert.equal(history.status, 200);
  const row = history.data.grabs.find(
    (grab: { releaseId: string }) => grab.releaseId === "rel-e2e-refused",
  );
  assert.ok(row, "a failed grab is history, not a disappearance");
  assert.equal(row.state, "failed");
  assert.equal(row.outcome, "send-refused:auth");
  assert.equal(row.chain.length, 1);
  assert.equal(row.chain[0].clientId, CLIENT_ID);
  assert.equal(row.chain[0].state, "abandoned", "nothing landed, so nothing was adopted");
  assert.equal(history.text.includes("btih"), false);
});

test("a protocol no configured client speaks is a 409, not an empty success", async (t) => {
  if (pendingMount(t)) return;

  const link = magnet("c");
  const reply = await post("/api/acquisition/grab", {
    release: {
      id: "rel-e2e-usenet",
      title: "E2E Usenet",
      link,
      protocol: "usenet",
    },
  });

  assert.equal(reply.status, 409);
  assert.match(reply.data.error.message, /usenet/);
  assert.equal(reply.text.includes(link), false);
});

test("a library-only media type refuses the grab its decision approved", async (t) => {
  if (pendingMount(t)) return;

  const recorded = await post("/api/decisions", {
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "rel-e2e-film",
    subjectName: "E2E Film",
    action: "grab",
    outcome: "approved",
    release: {
      indexerId: "torznab-acq",
      guid: "guid-film",
      infoHash: "f".repeat(40),
      sizeBytes: 4096,
    },
  });
  assert.equal(recorded.status, 201);
  const decisionId = recorded.data.decision.id as number;

  core.writeSettings([{ key: "media.movie.acquire", value: false }], "test:acquisition");
  t.after(() => core.writeSettings([{ key: "media.movie.acquire", value: true }], "test:acquisition"));

  const reply = await post("/api/acquisition/grab", {
    release: {
      id: "rel-e2e-film",
      title: "E2E Film Release",
      link: magnet("f"),
      protocol: "torrent",
      sizeBytes: 4096,
    },
    clientId: CLIENT_ID,
    decisionId,
  });

  assert.equal(reply.status, 403);
  assert.match(reply.data.error.message, /acquisition is off for movie/);
  assert.equal(reply.data.error.details.code, "acquisition-disabled");
  assert.equal(stub.added.includes(magnet("f")), false, "nothing reached the client");
});

test("a disabled media type refuses the grab even when acquire is still on", async (t) => {
  if (pendingMount(t)) return;

  const recorded = await post("/api/decisions", {
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "rel-e2e-disabled-film",
    subjectName: "E2E Disabled Film",
    action: "grab",
    outcome: "approved",
    release: {
      indexerId: "torznab-acq",
      guid: "guid-disabled-film",
      infoHash: "e".repeat(40),
      sizeBytes: 4096,
    },
  });
  assert.equal(recorded.status, 201);
  const decisionId = recorded.data.decision.id as number;

  core.writeSettings([{ key: "media.movie.enabled", value: false }], "test:acquisition");
  t.after(() => core.writeSettings([{ key: "media.movie.enabled", value: true }], "test:acquisition"));

  const reply = await post("/api/acquisition/grab", {
    release: {
      id: "rel-e2e-disabled-film",
      title: "E2E Disabled Film Release",
      link: magnet("e"),
      protocol: "torrent",
      sizeBytes: 4096,
    },
    clientId: CLIENT_ID,
    decisionId,
  });

  assert.equal(reply.status, 403);
  assert.equal(reply.data.error.details.code, "media-disabled");
  assert.equal(stub.added.includes(magnet("e")), false);
});

test("a grab names the decision that approved it, and the queue reads the link back", async (t) => {
  if (pendingMount(t)) return;

  // The decision names the release it approved. A decision that judged nothing
  // cannot authorise a send — that is the grab guard's first rule.
  const recorded = await post("/api/decisions", {
    mediaType: "music",
    subjectKind: "release",
    subjectId: "rel-e2e-decided",
    subjectName: "E2E Decided",
    action: "grab",
    outcome: "approved",
    release: {
      indexerId: "torznab-acq",
      guid: "guid-decided",
      infoHash: "d".repeat(40),
      sizeBytes: 8192,
    },
  });
  assert.equal(recorded.status, 201, "the decision is written through its own route");
  const decisionId = recorded.data.decision.id as number;
  assert.equal(typeof decisionId, "number");

  const link = magnet("d");
  const reply = await post("/api/acquisition/grab", {
    release: {
      id: "rel-e2e-decided",
      title: "E2E Decided Release",
      link,
      protocol: "torrent",
      sizeBytes: 8192,
    },
    clientId: CLIENT_ID,
    decisionId,
  });

  assert.equal(reply.status, 201);
  assert.equal(reply.data.grab.decisionId, decisionId);
  assert.ok(stub.added.includes(link), "the send still reaches the client");
  assert.equal(
    stub.adds.at(-1)?.get("category"),
    "music",
    "the decision's media type names the category, not the provider default",
  );
  assert.equal(
    stub.createdCategories.at(-1)?.get("savePath"),
    "/downloads/music",
    "the new category owns the media type's sub-folder",
  );
  assert.equal(
    stub.adds.at(-1)?.get("savepath"),
    null,
    "the category's own path is not overridden by the add",
  );

  const queue = await call("/api/downloads/queue");
  const row = queue.data.grabs.find(
    (grab: { releaseId: string }) => grab.releaseId === "rel-e2e-decided",
  );
  assert.ok(row, "the grab is in flight");
  assert.equal(row.decisionId, decisionId, "the queue carries the link");
  assert.equal(row.catalogKey, "music:release:rel-e2e-decided", "the queue names the library subject");
  assert.equal(row.mediaType, "music");

  const detail = await call(`/api/downloads/${String(row.id)}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.data.grab.decisionId, decisionId);
  assert.equal(detail.data.grab.catalogKey, "music:release:rel-e2e-decided");
});

test("a grab with no decision still sends and reports null", async (t) => {
  if (pendingMount(t)) return;

  const reply = await post("/api/acquisition/grab", {
    release: {
      id: "rel-e2e-manual",
      title: "E2E Manual Release",
      link: magnet("e"),
      protocol: "torrent",
    },
    clientId: CLIENT_ID,
  });

  assert.equal(reply.status, 201);
  assert.equal(reply.data.grab.state, "sent");
  assert.equal(reply.data.grab.decisionId, null);

  assert.equal(
    stub.adds.at(-1)?.get("category"),
    "tv",
    "a manual grab names no media type, so the provider default still applies",
  );
  assert.equal(stub.adds.at(-1)?.get("savepath"), null, "tv owns a save path");

  const queue = await call("/api/downloads/queue");
  const row = queue.data.grabs.find(
    (grab: { releaseId: string }) => grab.releaseId === "rel-e2e-manual",
  );
  assert.ok(row);
  assert.equal(row.decisionId, null);
  assert.equal(row.catalogKey, null, "a manual grab has no decision to link to");
  assert.equal(row.mediaType, null);
});

test("a recorded send without a client confirmation is not retried", async (t) => {
  if (pendingMount(t)) return;
  const link = magnet("f");
  const body = {
    release: { id: "rel-unconfirmed", title: "Unconfirmed release", link, protocol: "torrent" },
    clientId: CLIENT_ID,
  };
  stub.dropAnswer = true;
  let uncertain: Reply;
  try {
    uncertain = await post("/api/acquisition/grab", body);
  } finally {
    stub.dropAnswer = false;
  }
  assert.equal(uncertain.status, 201);
  assert.equal(uncertain.data.grab.state, "sent");
  assert.equal(uncertain.data.grab.clientItemId, null);
  const retry = await post("/api/acquisition/grab", body);
  assert.equal(retry.status, 201);
  assert.equal(retry.data.grab.id, uncertain.data.grab.id);
  assert.equal(retry.data.grab.clientItemId, null);
  assert.equal(stub.added.filter((sent) => sent === link).length, 1);
});
