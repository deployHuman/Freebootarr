/**
 * A stored definition used as a searchable provider, through the real app.
 *
 * The subject spans four layers that each have their own in-process specs, so
 * what this file proves is that they are actually joined:
 *
 * - a definition is written through `POST /api/definitions`;
 * - a provider row is written through `POST /api/providers`, naming that
 *   definition in `settings.definitionId`;
 * - `GET /api/search` builds the adapter from the row (`instantiateProvider`),
 *   makes the definition's one declared request and returns the mapped rows;
 * - `POST /api/providers/:id/test` reads the definition's declared capabilities
 *   as its own answer, because a definition has no caps document to fetch.
 *
 * The socket is a stub: `globalThis.fetch` answers only the definition's
 * `definitionStub` origin and passes everything else to the real transport the
 * harness uses to reach the app. No test contacts a real site, and the URL the
 * adapter built is asserted directly, which is the half an in-process spec
 * cannot see from the route.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { callJson, patchJson, postJson, startE2eApp, type E2eApp } from "./e2e-support.js";

const STUB_ORIGIN = "https://definition-stub.test";
/** The least a payload can be and still be a torrent: the bencoded announce key. */
const BENCODED_TORRENT = new TextEncoder().encode("d8:announce14:https://stub/ann4:infod4:name4:film12:piece lengthi16384e6:pieces0:ee");
const FIRST_LINK = "/d/1-fixture-search-path.torrent?token=fixture-search-query";
const SECOND_LINK = "/d/2-fixture-search-path.torrent?token=fixture-search-query";

/** A definition whose declared rows are the shape the stub answers. */
function definitionDocument(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    id: "stub-site",
    name: "Stub Site",
    protocol: "torrent",
    privacy: "public",
    baseUrl: STUB_ORIGIN,
    capabilities: {
      modes: { search: true, movie: true },
      defaultLimit: 10,
      maxLimit: 50,
      categories: [2000],
    },
    request: {
      path: "/search?q={query}&limit={limit}&cat={categories}",
      headers: { "x-api-version": "2" },
    },
    categories: [{ canonical: 2000, site: "movies" }],
    rows: {
      at: "data.results",
      fields: {
        title: { path: "name" },
        downloadUrl: { path: "link" },
        size: { path: "size", transform: "size" },
      },
    },
    ...overrides,
  };
}

let app: E2eApp;
let client: import("@freebootarr/core").MemoryClient;
let requests: string[] = [];
const realFetch = globalThis.fetch;

before(async () => {
  globalThis.fetch = async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(STUB_ORIGIN)) {
      requests.push(url);
      // A definition that declares a `downloadUrl` resolves it in-process, so the
      // download path has to answer with what a tracker actually sends. Serving
      // the search JSON for it made the adapter refuse a payload that was never a
      // torrent, and the grab came back 502.
      if (new URL(url).pathname.endsWith(".torrent")) {
        return new Response(BENCODED_TORRENT, {
          status: 200,
          headers: { "content-type": "application/x-bittorrent" },
        });
      }
      return new Response(
        JSON.stringify({
          data: {
            results: [
              { name: "A Film 2026 1080p", link: FIRST_LINK, size: "700 MB" },
              { name: "Another Film 2026 2160p", link: SECOND_LINK },
            ],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return realFetch(input, init);
  };
  app = await startE2eApp({
    env: { FREEBOOTARR_CONTACT_URL: "", FREEBOOTARR_TMDB_API_KEY: "" },
    setup: (core) => {
      client = new core.MemoryClient({ id: "definition-client" });
      return {
        acquisition: {
          clients: [client],
          service: new core.ProviderService(),
          store: new core.SqlGrabStore(),
        },
      };
    },
  });
});

after(async () => {
  globalThis.fetch = realFetch;
  await app.close();
});

async function storeDefinition(document: Record<string, unknown> = definitionDocument()): Promise<void> {
  const created = await postJson(app, "/api/definitions", document);
  assert.equal(created.status, 201, JSON.stringify(created.body));
}

async function createProvider(id: string, definitionId: string): Promise<void> {
  const created = await postJson(app, "/api/providers", {
    id,
    kind: "site",
    implementation: "definition",
    name: "Stub definition",
    settings: { definitionId },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
}

test("the implementations list offers the definition kind with its one field", async () => {
  const response = await callJson(app, "/api/providers/implementations?kind=site");
  assert.equal(response.status, 200);
  const implementations = response.body.implementations as {
    id: string;
    adapter: string | null;
    available: boolean;
    requiresDefinition: boolean;
    settings: { field: string; kind: string; required: boolean }[];
    secrets: { field: string }[];
  }[];

  const definition = implementations.find((entry) => entry.id === "definition");
  assert.ok(definition !== undefined, "the definition kind is listed");
  assert.equal(definition.adapter, "definition");
  assert.equal(definition.available, true);
  assert.equal(definition.requiresDefinition, false);
  assert.deepEqual(
    definition.settings.map((spec) => spec.field),
    ["definitionId"],
  );
  assert.equal(definition.settings[0]?.required, true);
  assert.equal(definition.settings[0]?.kind, "text");
  assert.deepEqual(
    definition.secrets.map((spec) => spec.field),
    ["username", "password", "twoFactor", "apiKey"],
    "the credentials a site login or API key can need, all optional on the generic kind",
  );
});

test("a provider refuses a definition id that is not stored", async () => {
  const refused = await postJson(app, "/api/providers", {
    id: "definition-missing",
    kind: "site",
    implementation: "definition",
    name: "Missing definition",
    settings: { definitionId: "nobody-stored-this" },
  });
  assert.equal(refused.status, 400, JSON.stringify(refused.body));
  const errors = refused.body.error.details.errors as { field: string; message: string }[];
  const fieldError = errors.find((entry) => entry.field === "settings.definitionId");
  assert.ok(fieldError !== undefined, "the refusal names the field");
  assert.match(fieldError.message, /no definition has this id/);
});

test("a provider refuses a definition file that no longer validates", async () => {
  fs.mkdirSync(path.join(app.stateDir, "definitions"), { recursive: true });
  fs.writeFileSync(
    path.join(app.stateDir, "definitions", "broken-site.json"),
    JSON.stringify({ version: 1, id: "broken-site" }),
    "utf8",
  );

  const refused = await postJson(app, "/api/providers", {
    id: "definition-broken",
    kind: "site",
    implementation: "definition",
    name: "Broken definition",
    settings: { definitionId: "broken-site" },
  });
  assert.equal(refused.status, 400, JSON.stringify(refused.body));
  const errors = refused.body.error.details.errors as { field: string; message: string }[];
  assert.match(
    errors.find((entry) => entry.field === "settings.definitionId")?.message ?? "",
    /does not validate/,
  );
  fs.rmSync(path.join(app.stateDir, "definitions", "broken-site.json"), { force: true });
});

test("a stored definition is searchable and its opaque references are safe to grab", async () => {
  await storeDefinition();
  await createProvider("definition-stub", "stub-site");

  const read = await callJson(app, "/api/providers/definition-stub");
  assert.equal(read.status, 200);
  assert.equal(read.body.provider.settings.definitionId, "stub-site");
  assert.equal(read.body.provider.available, true);
  assert.equal(read.body.provider.enabled, true);

  requests = [];
  const search = await callJson(app, "/api/search?mode=text&q=stub%20query");
  assert.equal(search.status, 200, JSON.stringify(search.body));

  assert.equal(search.body.counts.indexers, 1);
  assert.equal(search.body.counts.answered, 1);
  assert.equal(search.body.counts.candidates, 2);

  const outcome = search.body.outcomes[0] as {
    indexerId: string;
    indexerName: string;
    status: string;
    releaseCount: number;
  };
  assert.equal(outcome.indexerId, "definition-stub", "the provider id names the instance, not the document");
  assert.equal(outcome.indexerName, "Stub definition");
  assert.equal(outcome.status, "ok");
  assert.equal(outcome.releaseCount, 2);

  const candidates = search.body.candidates as {
    id: string;
    key: { tier: string; value: string };
    release: { id: string; guid: string; title: string; sizeBytes: number | null };
    origin: { indexerId: string };
    sources: { guid: string }[];
  }[];
  assert.equal(candidates.length, 2);
  const [first, second] = candidates;
  assert.ok(first !== undefined && second !== undefined);
  assert.equal(first.release.title, "A Film 2026 1080p");
  // `size` counts binary units: 700 MiB, not 700,000,000 bytes.
  assert.equal(first.release.sizeBytes, 700 * 1024 * 1024);
  assert.equal(first.origin.indexerId, "definition-stub");
  assert.match(first.id, /^release-v1-/);
  assert.equal(first.release.id, first.id);
  assert.equal(first.release.guid, first.id);
  assert.equal(first.sources[0]?.guid, first.id);
  assert.deepEqual(second.key, { tier: "guid", value: second.id });
  assert.doesNotMatch(JSON.stringify(search.body), /fixture-search-|definition-stub\.test/);

  assert.equal(requests.length, 1, "one search, one request");
  const url = new URL(requests[0] ?? "");
  assert.equal(url.origin, STUB_ORIGIN);
  assert.equal(url.pathname, "/search");
  assert.equal(url.searchParams.get("q"), "stub query");
  assert.equal(url.searchParams.get("limit"), "10", "the definition's declared default limit");
  assert.equal(url.searchParams.get("apikey"), null, "a definition provider carries no API key");

  const repeated = await callJson(app, "/api/search?mode=text&q=stub%20query");
  assert.equal(repeated.status, 200);
  assert.equal(repeated.body.candidates[0].release.guid, first.release.guid);

  const grabbed = await postJson(app, "/api/acquisition/grab", {
    candidate: {
      indexerId: first.origin.indexerId,
      guid: first.release.guid,
      title: first.release.title,
    },
  });
  assert.equal(grabbed.status, 201, JSON.stringify(grabbed.body));
  assert.equal(grabbed.body.grab.state, "sent");
  assert.equal(grabbed.body.grab.releaseId, first.id);
  // The payload form names the job by its release title: the bytes go to the
  // client, so there is no URL for it to name the job after.
  assert.equal((await client.list())[0]?.name, "A Film 2026 1080p");
  assert.doesNotMatch(JSON.stringify(grabbed.body), /fixture-search-|definition-stub\.test/);

  const queue = await callJson(app, "/api/downloads/queue");
  assert.equal(queue.status, 200);
  assert.equal(queue.body.grabs[0].releaseId, first.id);
  assert.doesNotMatch(JSON.stringify(queue.body), /fixture-search-|definition-stub\.test/);
});

test("a definition's declared capabilities stand in for a caps document", async () => {
  requests = [];
  const probe = await postJson(app, "/api/providers/definition-stub/test", {});
  assert.equal(probe.status, 200, JSON.stringify(probe.body));

  const result = probe.body.result as {
    ok: boolean;
    kind: string;
    protocol: string;
    privacy: string;
    capabilities: {
      modes: Record<string, boolean>;
      limits: { default: number; max: number };
      categories: number[];
    };
  };
  assert.equal(result.ok, true);
  assert.equal(result.kind, "indexer");
  assert.equal(result.protocol, "torrent");
  assert.equal(result.privacy, "public");
  assert.deepEqual(result.capabilities.modes, {
    search: true,
    tv: false,
    movie: true,
    music: false,
  });
  assert.deepEqual(result.capabilities.limits, { default: 10, max: 50 });
  assert.deepEqual(result.capabilities.categories, [2000]);

  assert.equal(requests.length, 1, "the probe makes exactly one request");
  assert.match(new URL(requests[0] ?? "").search, /q=test/);
});

test("a disabled definition provider contributes nothing, and says so", async () => {
  const disabled = await postJson(app, "/api/providers/definition-stub/disable", {});
  assert.equal(disabled.status, 200);

  const search = await callJson(app, "/api/search?mode=text&q=stub");
  assert.equal(search.status, 200);
  assert.equal(search.body.counts.indexers, 0);
  assert.match(String(search.body.note), /no indexers configured/);

  const enabled = await postJson(app, "/api/providers/definition-stub/enable", {});
  assert.equal(enabled.status, 200);
});

test("a shipped site is added by name and needs nothing else", async () => {
  const created = await postJson(app, "/api/providers", {
    id: "shipped-byrutor",
    kind: "site",
    implementation: "byrutor",
    name: "Byrutor",
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const provider = created.body.provider as {
    settings: Record<string, unknown>;
    secrets: Record<string, string>;
    available: boolean;
  };
  assert.deepEqual(
    provider.settings,
    { definitionId: "byrutor" },
    "the implementation writes the definition id, so no client has to know it",
  );
  assert.deepEqual(provider.secrets, {});
  assert.equal(provider.available, true);

  const read = await callJson(app, "/api/providers/shipped-byrutor");
  assert.equal(read.status, 200);
  assert.deepEqual((read.body.provider as { settings: Record<string, unknown> }).settings, {
    definitionId: "byrutor",
  });

  const removed = await callJson(app, "/api/providers/shipped-byrutor", { method: "DELETE" });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal((removed.body.provider as { archived: boolean }).archived, true);
});

test("a shipped site that signs in still refuses to be added without its credentials", async () => {
  const refused = await postJson(app, "/api/providers", {
    id: "shipped-tl-no-creds",
    kind: "site",
    implementation: "torrentleech",
    name: "TorrentLeech",
  });
  assert.equal(refused.status, 400, JSON.stringify(refused.body));
  const errors = refused.body.error.details.errors as { field: string }[];
  assert.deepEqual(
    errors.map((entry) => entry.field).sort(),
    ["secrets.password", "secrets.username"],
    "the credentials the document reads are the ones it insists on",
  );
});

test("a media type's configured indexer categories constrain its search request", async () => {
  await storeDefinition(
    definitionDocument({
      id: "category-site",
      name: "Category Site",
      capabilities: {
        modes: { search: true, movie: true },
        defaultLimit: 10,
        maxLimit: 50,
        categories: [100],
      },
      categories: [{ canonical: 100, site: "movies" }],
    }),
  );
  await createProvider("category-provider", "category-site");
  const configured = await patchJson(app, "/api/settings", {
    updates: [{ key: "media.movie.indexers.categories", value: [100] }],
  });
  assert.equal(configured.status, 200, JSON.stringify(configured.body));

  requests = [];
  const search = await callJson(app, "/api/search?mode=movie&q=movie%20query");
  assert.equal(search.status, 200, JSON.stringify(search.body));
  assert.equal(search.body.counts.indexers >= 1, true);
  const movieRequests = requests
    .map((entry) => new URL(entry))
    .filter((url) => url.searchParams.get("q") === "movie query");
  assert.ok(movieRequests.length > 0, "the movie search reached the stub");
  assert.ok(
    movieRequests.some((url) => url.searchParams.get("cat") === "movies"),
    `one configured provider request carried cat=movies: ${movieRequests.map((url) => url.toString()).join(", ")}`,
  );

  await patchJson(app, "/api/settings", {
    updates: [{ key: "media.movie.indexers.categories", value: [] }],
  });
});
