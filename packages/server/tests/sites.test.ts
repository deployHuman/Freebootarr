/**
 * The indexer read route, mounted the way `app.ts` will mount it.
 *
 * A stub backend, not the registry: this file pins the router's contract —
 * handled-or-not, the join to the implementation descriptor, the filters and
 * the refusal paths — without opening a database or a tracker connection.
 */

import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  CATEGORY_CATALOGUE,
  indexerCapabilities,
  type Indexer,
  type IndexerCapabilitiesStatus,
  type ProviderImplementation,
  type ProviderView,
} from "@freebootarr/core";
import type { SiteBackend, SiteDeps } from "../src/sites.js";

type SiteRoutes = typeof import("../src/sites.js");

interface IndexerCapabilitiesPayload {
  status: "fresh" | "stale" | "declared" | "none";
  capabilities: {
    modes: Record<string, boolean>;
    parameters: string[];
    limits: { max: number; default: number };
    categories: number[];
    pagination?: "none" | "offset";
  } | null;
  fetchedAt: number | null;
  lastError: string | null;
}

interface SitesPayload {
  sites: {
    id: string;
    name: string;
    implementation: string;
    implementationLabel: string | null;
    enabled: boolean;
    available: boolean;
    unavailableReason: string | null;
    protocol: string | null;
    privacy: string | null;
    catalogueId: string | null;
    requiresDefinition: boolean;
    suggestedDomains: string[];
    settings: Record<string, unknown>;
    hasSecrets: boolean;
    capabilitiesStatus?: IndexerCapabilitiesPayload;
  }[];
  count: number;
  categories: {
    id: number;
    name: string;
    label: string;
    parent: number | null;
    mediaType: string | null;
  }[];
  probe: { method: string; path: string; note: string };
  search: { method: string; path: string };
}

interface ErrorPayload {
  error: { message: string };
}

const TORZNAB: ProviderImplementation = {
  id: "torznab",
  kind: "site",
  label: "Torznab",
  available: true,
  unavailableReason: null,
  adapter: "torznab",
  settings: [],
  secrets: [],
  defaults: {},
  protocol: "torrent",
  privacy: "private",
  catalogueId: null,
  suggestedDomains: [],
  requiresDefinition: false,
};

function providerRow(overrides: Partial<ProviderView> & Pick<ProviderView, "id">): ProviderView {
  return {
    kind: "site",
    implementation: "torznab",
    name: "Example",
    enabled: true,
    archived: false,
    settings: { baseUrl: "https://tracker.example" },
    available: true,
    unavailableReason: null,
    // A mask, exactly as the registry's read path produces it. The route must
    // not serialise this object at all, so the mask never appears in a listing.
    secrets: { apikey: "••••f9bc" },
    hasSecrets: true,
    createdAt: "2026-12-04T20:00:00.000Z",
    updatedAt: "2026-12-04T20:00:00.000Z",
    archivedAt: null,
    ...overrides,
  };
}

const ROWS: readonly ProviderView[] = [
  providerRow({ id: "tracker-one", name: "Tracker One" }),
  providerRow({
    id: "tracker-two",
    name: "Tracker Two",
    implementation: "mystery",
    enabled: false,
    available: false,
    unavailableReason: "unknown-implementation",
  }),
  providerRow({ id: "tracker-old", name: "Tracker Old", archived: true, enabled: false }),
];

const listCalls: unknown[] = [];
const implementationCalls: unknown[] = [];

/**
 * The adapters `?capabilities=true` sees. Null means the backend cannot build
 * one, which the route must turn into a per-row `none`, never a failed page.
 */
let adapters: ((id: string) => Indexer) | null = null;

const backend: SiteBackend = {
  list(filter) {
    listCalls.push(filter);
    return ROWS.filter((row) => filter.includeArchived === true || !row.archived);
  },
  implementations(kind) {
    implementationCalls.push(kind);
    return [TORZNAB];
  },
  indexer(id) {
    if (adapters === null) throw new Error(`no adapter is installed for ${id}`);
    return adapters(id);
  },
};

let deps: SiteDeps = { backend };

const CAPABILITIES = indexerCapabilities({
  modes: { search: true, tv: true, movie: false, music: false },
  parameters: ["q", "season", "ep"],
  limits: { max: 100, default: 50 },
  categories: [2000, 5000],
  pagination: "offset",
});

const FETCHED_AT = Date.parse("2026-12-05T09:00:00.000Z");

interface FakeIndexer {
  readonly indexer: Indexer;
  /** How many times the route called `test()`; it must always be zero. */
  readonly testCalls: () => number;
}

/**
 * A minimal indexer. `read` is the snapshot, or a rejection once it is called;
 * `withStatus: false` models an adapter that predates `capabilitiesStatus()`.
 */
function fakeIndexer(
  id: string,
  read: () => Promise<IndexerCapabilitiesStatus>,
  options: { withStatus?: boolean } = {},
): FakeIndexer {
  let testCalls = 0;
  const indexer: Indexer = {
    id,
    name: id,
    protocol: "torrent",
    privacy: "private",
    capabilities: async () => (await read()).capabilities,
    ...(options.withStatus === false ? {} : { capabilitiesStatus: read }),
    search: async () => [],
    resolve: async () => {
      throw new Error("the listing route never resolves a download");
    },
    test: async () => {
      testCalls += 1;
    },
  };
  return { indexer, testCalls: () => testCalls };
}

function snapshot(
  overrides: Partial<IndexerCapabilitiesStatus> = {},
): IndexerCapabilitiesStatus {
  return {
    capabilities: CAPABILITIES,
    fetchedAt: FETCHED_AT,
    stale: false,
    lastError: null,
    ...overrides,
  };
}

let routes: SiteRoutes;
let helpers: typeof import("../src/http.js");
let server: http.Server;
let base: string;

before(async () => {
  routes = await import("../src/sites.js");
  helpers = await import("../src/http.js");

  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    void routes
      .handleSites(
        request,
        response,
        url,
        url.pathname,
        request.method ?? "GET",
        deps,
      )
      .then((handled) => {
        if (!handled) helpers.send(response, 404, { error: { message: "not ours" } });
      })
      .catch((error: unknown) => {
        if (error instanceof helpers.HttpError) {
          helpers.send(response, error.status, {
            error: {
              message: error.message,
              ...(error.details === undefined ? {} : { details: error.details }),
            },
          });
          return;
        }
        helpers.send(response, 500, { error: { message: "internal error" } });
      });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  deps = { backend };
  adapters = null;
});

async function get(path: string): Promise<{ status: number; body: unknown; headers: Headers }> {
  const response = await fetch(`${base}${path}`);
  return { status: response.status, body: await response.json(), headers: response.headers };
}

test("GET /api/sites joins each row to its implementation", async () => {
  listCalls.length = 0;
  implementationCalls.length = 0;

  const answer = await get("/api/sites");
  assert.equal(answer.status, 200);

  const body = answer.body as SitesPayload;
  assert.equal(body.count, 2);
  assert.equal(body.sites.length, 2);
  assert.deepEqual(listCalls[0], { kind: "site", includeArchived: false });
  assert.deepEqual(implementationCalls, ["site"]);

  const known = body.sites.find((row) => row.id === "tracker-one");
  assert.ok(known !== undefined);
  assert.equal(known.implementationLabel, "Torznab");
  assert.equal(known.protocol, "torrent");
  assert.equal(known.privacy, "private");
  assert.equal(known.requiresDefinition, false);
  assert.equal(known.hasSecrets, true);
  assert.deepEqual(known.settings, { baseUrl: "https://tracker.example" });

  const unknown = body.sites.find((row) => row.id === "tracker-two");
  assert.ok(unknown !== undefined);
  assert.equal(unknown.implementationLabel, null);
  assert.equal(unknown.protocol, null);
  assert.equal(unknown.available, false);
  assert.equal(unknown.unavailableReason, "unknown-implementation");

  assert.equal(body.probe.path, "/api/providers/:id/test");
  assert.equal(body.search.path, "/api/search");
  assert.deepEqual(
    body.categories,
    CATEGORY_CATALOGUE,
    "the category picker reads the core tree through this route, not a second list",
  );
  assert.equal(body.categories.find((category) => category.id === 111)?.label, "Movies · HD");
  assert.equal(body.categories.find((category) => category.id === 311)?.label, "Music · Lossless");
});

test("a listing never carries a secret or a mask", async () => {
  const answer = await get("/api/sites");
  const text = JSON.stringify(answer.body);
  assert.equal(text.includes("••••"), false, "the mask must not be serialised");
  assert.equal(text.includes("apikey"), false, "no secret field name is echoed");
  const rows = (answer.body as SitesPayload).sites;
  assert.ok(rows.every((row) => !("secrets" in row)));
});

test("includeArchived and enabled narrow the rows without changing the shape", async () => {
  const archived = await get("/api/sites?includeArchived=true");
  assert.equal(archived.status, 200);
  assert.equal((archived.body as SitesPayload).count, 3);

  const disabled = await get("/api/sites?enabled=false");
  const disabledRows = (disabled.body as SitesPayload).sites;
  assert.ok(disabledRows.every((row) => row.enabled === false));
  assert.deepEqual(
    disabledRows.map((row) => row.id),
    ["tracker-two"],
  );
});

test("a bad boolean is a 400 naming the parameter", async () => {
  const answer = await get("/api/sites?includeArchived=maybe");
  assert.equal(answer.status, 400);
  assert.equal((answer.body as ErrorPayload).error.message, "includeArchived must be true or false");
});

test("an unknown sub-route under /api/sites is a 404", async () => {
  const answer = await get("/api/sites/tracker-one");
  assert.equal(answer.status, 404);
  assert.equal((answer.body as ErrorPayload).error.message, "not found");
});

test("a non-GET method is a 405 with the allowed verb", async () => {
  const response = await fetch(`${base}/api/sites`, { method: "POST" });
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "GET");
  const body = (await response.json()) as ErrorPayload;
  assert.match(body.error.message, /not allowed/);
});

test("the router declines a path it does not own", async () => {
  const handled = await routes.handleSites(
    {} as IncomingMessage,
    {} as ServerResponse,
    new URL("http://localhost/api/search?q=x"),
    "/api/search",
    "GET",
    { backend },
  );
  assert.equal(handled, false);
});

// ------------------------------------------------- capability snapshots on demand

test("the default listing carries no capability snapshot and builds no adapter", async () => {
  const response = await get("/api/sites");

  assert.equal(response.status, 200);
  const payload = response.body as SitesPayload;
  assert.equal(payload.sites.length, 2);
  for (const row of payload.sites) {
    assert.equal(row.capabilitiesStatus, undefined, "the list does not probe by default");
  }
  assert.match(payload.probe.note, /do not probe/);
});

test("?capabilities=true reports each row's snapshot, with its paging", async () => {
  const fresh = fakeIndexer("tracker-one", async () => snapshot());
  adapters = (id) => (id === "tracker-one" ? fresh.indexer : fakeIndexer(id, async () => snapshot()).indexer);

  const response = await get("/api/sites?capabilities=true");

  assert.equal(response.status, 200);
  const payload = response.body as SitesPayload;
  const byId = new Map(payload.sites.map((row) => [row.id, row]));
  const row = byId.get("tracker-one");
  assert.equal(row?.capabilitiesStatus?.status, "fresh");
  assert.equal(row?.capabilitiesStatus?.capabilities?.pagination, "offset");
  assert.equal(row?.capabilitiesStatus?.fetchedAt, FETCHED_AT);
  assert.equal(row?.capabilitiesStatus?.lastError, null);
  assert.equal(fresh.testCalls(), 0, "the surface reads the snapshot, never a live probe");
});

test("a stale snapshot is reported as stale with the reason it carries", async () => {
  adapters = (id) =>
    fakeIndexer(id, async () =>
      snapshot({ stale: true, lastError: "restored from the previous process" }),
    ).indexer;

  const response = await get("/api/sites?capabilities=true");
  const payload = response.body as SitesPayload;

  assert.equal(payload.sites[0]?.capabilitiesStatus?.status, "stale");
  assert.match(payload.sites[0]?.capabilitiesStatus?.lastError ?? "", /previous process/);
});

test("a tracker that does not answer is a per-row none, not a failed listing", async () => {
  adapters = (id) => {
    if (id === "tracker-one") {
      return fakeIndexer(id, async () => {
        throw new Error("caps endpoint timed out");
      }).indexer;
    }
    return fakeIndexer(id, async () => snapshot()).indexer;
  };

  const response = await get("/api/sites?capabilities=true");

  assert.equal(response.status, 200, "one dead tracker must not fail the page");
  const payload = response.body as SitesPayload;
  const first = payload.sites.find((row) => row.id === "tracker-one");
  const second = payload.sites.find((row) => row.id !== "tracker-one");
  assert.equal(first?.capabilitiesStatus?.status, "none");
  assert.match(first?.capabilitiesStatus?.lastError ?? "", /timed out/);
  assert.equal(first?.capabilitiesStatus?.capabilities, null);
  assert.equal(second?.capabilitiesStatus?.status, "fresh");
});

test("an unbuildable adapter is none, and a stateless adapter reports its declaration", async () => {
  const stateless = fakeIndexer("tracker-two", async () => snapshot(), { withStatus: false });
  adapters = (id) => {
    if (id === "tracker-one") throw new Error("provider is unavailable");
    return stateless.indexer;
  };

  const response = await get("/api/sites?capabilities=true");
  const payload = response.body as SitesPayload;

  const unbuildable = payload.sites.find((row) => row.id === "tracker-one");
  assert.equal(unbuildable?.capabilitiesStatus?.status, "none");
  assert.match(unbuildable?.capabilitiesStatus?.lastError ?? "", /unavailable/);
  const declared = payload.sites.find((row) => row.id !== "tracker-one");
  assert.equal(declared?.capabilitiesStatus?.status, "declared");
  assert.deepEqual(declared?.capabilitiesStatus?.capabilities?.modes, CAPABILITIES.modes);
  assert.equal(declared?.capabilitiesStatus?.fetchedAt, null);
  assert.equal(declared?.capabilitiesStatus?.lastError, null);
  assert.equal(stateless.testCalls(), 0, "reading a declaration never becomes a live probe");
});

test("a stateless adapter whose declaration fails is none, with the reason", async () => {
  adapters = (id) => ({
    id,
    name: id,
    protocol: "torrent",
    privacy: "public",
    capabilities: async () => {
      throw new Error("the definition no longer validates");
    },
    search: async () => [],
    resolve: async () => {
      throw new Error("the listing route never resolves a download");
    },
    test: async () => {},
  });

  const response = await get("/api/sites?capabilities=true");
  const payload = response.body as SitesPayload;

  for (const row of payload.sites) {
    assert.equal(row.capabilitiesStatus?.status, "none");
    assert.match(row.capabilitiesStatus?.lastError ?? "", /no longer validates/);
    assert.equal(row.capabilitiesStatus?.capabilities, null);
  }
});

test("a backend that cannot build adapters says so on every row", async () => {
  deps = {
    backend: {
      list: (filter) => backend.list(filter),
      implementations: (kind) => backend.implementations(kind),
    },
  };

  const response = await get("/api/sites?capabilities=true");

  assert.equal(response.status, 200);
  const payload = response.body as SitesPayload;
  for (const row of payload.sites) {
    assert.equal(row.capabilitiesStatus?.status, "none");
    assert.match(row.capabilitiesStatus?.lastError ?? "", /does not build indexer adapters/);
  }
});
