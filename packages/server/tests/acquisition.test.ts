/**
 * The acquisition route, mounted the way `app.ts` will mount it.
 *
 * The route is the first thing in the repository that constructs a
 * `GrabManager`, so what is pinned here is the composition, not the manager
 * (its own tests live in core): a grab reaches a client, a definite refusal
 * fails over, the attempt chain lands in the shared store, and nothing an
 * operator typed into a provider row travels back out.
 *
 * `app.ts` belongs to the coordinator, so the test mounts `handleAcquisition`
 * itself. The clients in the grab tests are `MemoryClient` instances injected
 * through `deps.clients`; the registry is real, because the clients route and
 * the "no client available" answer are resolutions of real provider rows. No
 * network is touched and no real time passes.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

import type {
  AddRequest,
  DownloadClient,
  Indexer,
  Release,
} from "@freebootarr/core";

const stateDir = fs.mkdtempSync(path.join(process.cwd(), ".tmp-acquisition-routes-"));
process.env.FREEBOOTARR_STATE_DIR = stateDir;
delete process.env.OVERTURE_STATE_DIR;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("@freebootarr/core");
type AcquisitionModule = typeof import("../src/acquisition.js");
type DownloadsModule = typeof import("../src/downloads.js");
type AcquisitionDeps = import("../src/acquisition.js").AcquisitionDeps;

const PASSWORD = "acquisition-test-password-0123456789";

function magnet(character: string): string {
  return `magnet:?xt=urn:btih:${character.repeat(40)}`;
}

let core: Core;
let acquisition: AcquisitionModule;
let downloads: DownloadsModule;
let service: import("@freebootarr/core").ProviderService;
let server: http.Server;
let base: string;
let deps: AcquisitionDeps;

before(async () => {
  core = await import("@freebootarr/core");
  core.migrate();
  acquisition = await import("../src/acquisition.js");
  downloads = await import("../src/downloads.js");
  const httpModule = await import("../src/http.js");

  service = new core.ProviderService({ logger: core.NOOP_LOGGER });
  service.create({
    id: "qbt-off",
    kind: "download-client",
    implementation: "qbittorrent",
    name: "Disabled qBittorrent",
    settings: { baseUrl: "http://127.0.0.1:9" },
    secrets: { password: PASSWORD },
  });
  service.setEnabled("qbt-off", false);

  deps = { store: new core.MemoryGrabStore(), service };

  const listener: http.RequestListener = (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    // Both routers, in the order `app.ts` mounts them, so a grab's persisted
    // effect can be read back through the queue and the detail route.
    void acquisition
      .handleAcquisition(request, response, url, url.pathname, request.method ?? "GET", deps)
      .then((handled) => {
        if (handled || response.headersSent) return true;
        return downloads
          .handleDownloads(request, response, url, url.pathname, request.method ?? "GET", {
            store: deps.store,
          })
          .then((alsoHandled) => alsoHandled || response.headersSent);
      })
      .then((handled) => {
        if (handled) return;
        httpModule.send(response, 404, { error: { message: "not found" } });
      })
      .catch((error: unknown) => {
        if (response.headersSent) {
          response.destroy();
          return;
        }
        if (error instanceof httpModule.HttpError) {
          httpModule.send(response, error.status, {
            error: {
              message: error.message,
              ...(error.details === undefined ? {} : { details: error.details }),
            },
          });
          return;
        }
        httpModule.send(response, 500, { error: { message: "internal error" } });
      });
  };

  server = http.createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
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

function grabBody(
  releaseId: string,
  link: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    release: {
      id: releaseId,
      title: `Release ${releaseId}`,
      link,
      protocol: "torrent",
      sizeBytes: 1024,
    },
    ...overrides,
  };
}

test("a grab is sent, recorded once, and its link never leaves the server", async () => {
  const accepting = new core.MemoryClient({ id: "accepting" });
  const store = new core.MemoryGrabStore();
  deps = { store, service, clients: [accepting] };

  const link = magnet("a");
  const reply = await post("/api/acquisition/grab", grabBody("rel-ok", link));

  assert.equal(reply.status, 201);
  assert.equal(reply.data.grab.releaseId, "rel-ok");
  assert.equal(reply.data.grab.state, "sent");
  assert.equal(reply.data.grab.clientId, "accepting");
  assert.equal(reply.data.grab.attempts, 1);
  assert.equal(typeof reply.data.grab.intentId, "string");

  assert.equal(reply.text.includes(link), false, "the API never echoes the link");
  assert.equal(reply.text.includes("btih"), false);

  const grabs = await store.listGrabs();
  assert.equal(grabs.length, 1, "one grab is one row");
  assert.equal(grabs[0]?.releaseId, "rel-ok");
  assert.equal(grabs[0]?.state, "sent");

  const intents = await store.listIntents();
  assert.equal(intents.length, 1, "one send is one intent");
  assert.equal(intents[0]?.state, "resolved");
  assert.equal(intents[0]?.clientId, "accepting");
  assert.equal(intents[0]?.link, link, "the link is stored, because a resend needs it");
});

test("a candidate grab sends the payload the indexer resolved, not the tracker URL", async () => {
  const bytes = new TextEncoder().encode("d8:announce13:http://tracker");
  const release = {
    id: "release-1",
    title: "The Show S01E01 1080p",
    sizeBytes: 1024,
    publishedAt: null,
    categories: [],
    indexerCategories: [],
    downloadUrl: "https://tracker.example.test/download/1/torrent",
    infoUrl: null,
    guid: "guid-1",
    protocol: "torrent",
    seeders: 1,
    peers: 0,
    magnetUri: null,
    infoHash: null,
  } as unknown as Release;
  const resolved: string[] = [];
  const indexer = {
    id: "definition-site",
    name: "Definition Site",
    protocol: "torrent",
    privacy: "private",
    capabilities: async () => ({
      modes: { search: true, tv: true, movie: false, music: false },
      parameters: ["q"],
      limits: { default: 50, max: 100 },
      categories: [],
      pagination: "none" as const,
    }),
    search: async () => [release],
    resolve: async (link: string) => {
      resolved.push(link);
      return { kind: "torrent", bytes };
    },
    test: async () => undefined,
  } as unknown as Indexer;
  const added: AddRequest[] = [];
  const client = {
    id: "payload-client",
    protocol: "torrent",
    test: async () => undefined,
    list: async () => [],
    get: async () => null,
    add: async (request: AddRequest) => {
      added.push(request);
      return { id: "client-item", duplicate: false };
    },
    remove: async () => undefined,
  } as unknown as DownloadClient;

  const store = new core.MemoryGrabStore();
  deps = { store, service, indexers: [indexer], clients: [client] };

  const { searchResultRef } = await import("../src/search-deps.js");
  const ref = searchResultRef(indexer.id, release.guid);
  const reply = await post("/api/acquisition/grab", {
    candidate: { indexerId: indexer.id, guid: ref, title: release.title },
  });

  assert.equal(reply.status, 201);
  assert.deepEqual(resolved, [release.downloadUrl], "the link is fetched with the indexer's session");
  assert.equal(added.length, 1);
  assert.equal(added[0]?.payload?.contentType, "application/x-bittorrent");
  assert.deepEqual(added[0]?.payload?.bytes, bytes);
  assert.equal(added[0]?.name, release.title, "the title names the payload add");
  assert.equal(reply.text.includes(release.downloadUrl), false, "the tracker URL is never echoed");
});

test("a candidate re-searches with the parser's title when the raw title misses", async () => {
  const title = "Tears of Steel (2012) 1080p WEBRip x264 -YTS";
  const link = magnet("a");
  const release = {
    id: "guid-tears",
    title,
    sizeBytes: 1024,
    publishedAt: null,
    categories: [],
    indexerCategories: [],
    downloadUrl: link,
    infoUrl: null,
    guid: "guid-tears",
    protocol: "torrent",
    seeders: 1,
    peers: 0,
    magnetUri: link,
    infoHash: "a".repeat(40),
  } as unknown as Release;
  const queries: string[] = [];
  const indexer = {
    id: "definition-site",
    name: "Definition Site",
    protocol: "torrent",
    privacy: "private",
    search: async (request: { query?: string }) => {
      const query = request.query ?? "";
      queries.push(query);
      return query === "Tears of Steel" ? [release] : [];
    },
    resolve: async () => ({ kind: "magnet", uri: link }),
    test: async () => undefined,
  } as unknown as Indexer;
  const client = new core.MemoryClient({ id: "parsed-title-client" });
  deps = { store: new core.MemoryGrabStore(), service, indexers: [indexer], clients: [client] };

  const { searchResultRef } = await import("../src/search-deps.js");
  const ref = searchResultRef(indexer.id, release.guid);
  const reply = await post("/api/acquisition/grab", {
    candidate: { indexerId: indexer.id, guid: ref, title },
  });

  assert.equal(reply.status, 201);
  assert.deepEqual(queries, [title, "Tears of Steel"]);
  assert.equal(reply.text.includes("magnet:"), false, "the link is never echoed");
});

test("a definite refusal fails over to the next client, and both attempts persist", async () => {
  const refusing = new core.MemoryClient({ id: "refusing" });
  const accepting = new core.MemoryClient({ id: "accepting" });
  refusing.failWith("rejected", "the client refused the job");
  const store = new core.MemoryGrabStore();
  deps = { store, service, clients: [refusing, accepting] };

  const link = magnet("b");
  const reply = await post("/api/acquisition/grab", grabBody("rel-failover", link));

  assert.equal(reply.status, 201);
  assert.equal(reply.data.grab.state, "sent");
  assert.equal(reply.data.grab.clientId, "accepting");
  assert.equal(reply.data.grab.attempts, 2);
  assert.equal(reply.text.includes(link), false);

  const grabs = await store.listGrabs();
  assert.equal(grabs.length, 1, "a failover is one grab, not two");
  assert.equal(grabs[0]?.attempts, 2);

  const intents = await store.listIntents();
  assert.equal(intents.length, 2, "both attempts are recorded");
  assert.deepEqual(
    intents.map((intent) => intent.clientId),
    ["refusing", "accepting"],
  );
  assert.equal(intents[0]?.state, "abandoned", "the refusal definitely landed nowhere");
  assert.equal(intents[1]?.state, "resolved");
});

test("no available client is a 409 that names every skipped one", async () => {
  deps = { store: new core.MemoryGrabStore(), service };

  const link = magnet("c");
  const reply = await post("/api/acquisition/grab", grabBody("rel-none", link));

  assert.equal(reply.status, 409);
  assert.match(reply.data.error.message, /no download client/);
  assert.equal(reply.data.error.details.unavailable[0].providerId, "qbt-off");
  assert.match(reply.data.error.details.unavailable[0].reason, /disabled/);
  assert.equal(reply.text.includes(link), false);
});

test("an unknown client id is a 400 and a configured one that cannot take it is a 409", async () => {
  const accepting = new core.MemoryClient({ id: "accepting" });
  deps = { store: new core.MemoryGrabStore(), service, clients: [accepting] };

  const unknown = await post(
    "/api/acquisition/grab",
    grabBody("rel-unknown-client", magnet("d"), { clientId: "nobody" }),
  );
  assert.equal(unknown.status, 400);
  assert.equal(unknown.data.error.message, "no download client has id nobody");

  deps = { store: new core.MemoryGrabStore(), service };
  const refused = await post(
    "/api/acquisition/grab",
    grabBody("rel-disabled-client", magnet("e"), { clientId: "qbt-off" }),
  );
  assert.equal(refused.status, 409);
  assert.equal(refused.data.error.details.providerId, "qbt-off");
});

test("a malformed release is refused before anything is sent", async () => {
  const accepting = new core.MemoryClient({ id: "accepting" });
  const store = new core.MemoryGrabStore();
  deps = { store, service, clients: [accepting] };

  const badProtocol = await post("/api/acquisition/grab", {
    release: { id: "rel-1", title: "T", link: magnet("f"), protocol: "http" },
  });
  assert.equal(badProtocol.status, 400);
  assert.match(badProtocol.data.error.message, /torrent or usenet/);

  const missingTitle = await post("/api/acquisition/grab", {
    release: { id: "rel-1", link: magnet("f"), protocol: "torrent" },
  });
  assert.equal(missingTitle.status, 400);

  const missingLink = await post("/api/acquisition/grab", {
    release: { id: "rel-1", title: "T", link: "", protocol: "torrent" },
  });
  assert.equal(missingLink.status, 400);

  const badSize = await post(
    "/api/acquisition/grab",
    grabBody("rel-1", magnet("f"), {
      release: {
        id: "rel-1",
        title: "T",
        link: magnet("f"),
        protocol: "torrent",
        sizeBytes: -1,
      },
    }),
  );
  assert.equal(badSize.status, 400);

  assert.equal((await store.listGrabs()).length, 0, "a refusal writes nothing");
  assert.equal((await store.listIntents()).length, 0);
});

test("the clients route names what is configured without echoing a secret", async () => {
  deps = { store: new core.MemoryGrabStore(), service };

  const reply = await call("/api/acquisition/clients");
  assert.equal(reply.status, 200);
  assert.deepEqual(reply.data.clients, [
    {
      id: "qbt-off",
      name: "Disabled qBittorrent",
      implementation: "qbittorrent",
      available: false,
    },
  ]);
  assert.equal(reply.data.unavailable[0].providerId, "qbt-off");
  assert.match(reply.data.unavailable[0].reason, /disabled/);

  assert.equal(reply.text.includes(PASSWORD), false, "a stored secret is never echoed");
  assert.equal(reply.text.includes("baseUrl"), false, "settings are not part of the view");
});

test("the route is POST-and-GET only and does not answer for its siblings", async () => {
  deps = { store: new core.MemoryGrabStore(), service };

  assert.equal((await call("/api/acquisition/grab")).status, 405);
  assert.equal((await call("/api/acquisition/clients", { method: "POST", body: "{}" })).status, 405);
  assert.equal((await call("/api/acquisition/other")).status, 404);
  assert.equal((await call("/api/acquisition")).status, 404);
});

/**
 * An approved grab decision, with the release it judged.
 *
 * The release is not decoration: the guard refuses an approved grab decision that
 * carries none, because "a decision approved this" and "a decision approved *this*
 * release" are different claims, and only the second may authorise a send. The
 * fixture recorded no release, so it was asserting a decision that could not have
 * existed.
 */
function approvedGrabDecision(subjectId: string, infoHash: string): number {
  return core.recordDecision({
    mediaType: "music",
    subjectKind: "release",
    subjectId,
    subjectName: `Release ${subjectId}`,
    action: "grab",
    outcome: "approved",
    release: { indexerId: "torznab-a", guid: `guid-${subjectId}`, infoHash, sizeBytes: 1024 },
  }).id;
}

test("a grab names the decision that approved it, and the routes read it back", async () => {
  const accepting = new core.MemoryClient({ id: "accepting" });
  const store = new core.MemoryGrabStore();
  deps = { store, service, clients: [accepting] };

  const decisionId = approvedGrabDecision("rel-decided", "g".repeat(40));
  const reply = await post(
    "/api/acquisition/grab",
    grabBody("rel-decided", magnet("g"), { decisionId }),
  );

  assert.equal(reply.status, 201);
  assert.equal(reply.data.grab.decisionId, decisionId, "the response echoes the link");
  assert.equal((await store.listGrabs())[0]?.decisionId, decisionId, "and the record has it");

  const queue = await call("/api/downloads/queue");
  const row = queue.data.grabs.find(
    (grab: { releaseId: string }) => grab.releaseId === "rel-decided",
  );
  assert.ok(row, "the grab is in the queue");
  assert.equal(row.decisionId, decisionId);

  const detail = await call(`/api/downloads/${String(row.id)}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.data.grab.decisionId, decisionId);
  assert.equal(detail.data.chain[0].clientId, "accepting");
});

test("a grab without a decision reports null, not a guessed decision", async () => {
  const accepting = new core.MemoryClient({ id: "accepting" });
  const store = new core.MemoryGrabStore();
  deps = { store, service, clients: [accepting] };

  const reply = await post("/api/acquisition/grab", grabBody("rel-manual", magnet("h")));
  assert.equal(reply.status, 201);
  assert.equal(reply.data.grab.decisionId, null);

  const queue = await call("/api/downloads/queue");
  const row = queue.data.grabs.find(
    (grab: { releaseId: string }) => grab.releaseId === "rel-manual",
  );
  assert.ok(row);
  assert.equal(row.decisionId, null);
});

test("an unknown, malformed or non-grab decision is a 400 before anything is sent", async () => {
  const accepting = new core.MemoryClient({ id: "accepting" });
  const store = new core.MemoryGrabStore();
  deps = { store, service, clients: [accepting] };

  const unknown = await post(
    "/api/acquisition/grab",
    grabBody("rel-unknown-decision", magnet("i"), { decisionId: 999_999 }),
  );
  assert.equal(unknown.status, 400);
  assert.equal(unknown.data.error.message, "no decision has id 999999");
  assert.equal(unknown.data.error.details.field, "decisionId");

  const wrongAction = core.recordDecision({
    mediaType: "music",
    subjectKind: "release",
    subjectId: "rel-imported",
    action: "import",
    outcome: "approved",
  });
  const imported = await post(
    "/api/acquisition/grab",
    grabBody("rel-imported", magnet("j"), { decisionId: wrongAction.id }),
  );
  assert.equal(imported.status, 400);
  assert.equal(
    imported.data.error.message,
    `decision ${String(wrongAction.id)} has action import, not grab`,
  );
  assert.equal(imported.data.error.details.action, "import");

  for (const decisionId of ["1", 0, -2, 1.5]) {
    const malformed = await post(
      "/api/acquisition/grab",
      grabBody("rel-malformed", magnet("k"), { decisionId }),
    );
    assert.equal(malformed.status, 400, `decisionId ${String(decisionId)} must be refused`);
    assert.equal(malformed.data.error.message, "decisionId must be a positive integer");
  }

  assert.equal((await store.listGrabs()).length, 0, "a refused link writes nothing");
  assert.equal((await store.listIntents()).length, 0);
});
