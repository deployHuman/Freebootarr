import assert from "node:assert/strict";
import { test } from "node:test";

import { applyArrImport, type ArrImportWriter } from "../src/arr-import/apply.js";
import { readArrInitialize } from "../src/arr-import/key.js";
import {
  composeClientBaseUrl,
  composeIndexerBaseUrl,
  defaultArrChoices,
  planArrImport,
  type ArrExistingProvider,
  type ArrPlanContext,
} from "../src/arr-import/plan.js";
import { suggestRoot } from "../src/arr-import/paths.js";
import { readArrSnapshot } from "../src/arr-import/read.js";
import { arrTarget } from "../src/arr-import/target.js";
import { PROVIDER_ID_MAX_LENGTH } from "../src/registry/types.js";
import {
  ARR_FIELD_MASK,
  ArrImportError,
  type ArrSnapshot,
  type ArrDownloadClient,
  type ArrImportChoices,
  type ArrIndexer,
} from "../src/arr-import/types.js";

function sonarrSnapshot(overrides: Partial<ArrSnapshot> = {}): ArrSnapshot {
  return {
    kind: "sonarr",
    baseUrl: "http://192.168.1.10:8989",
    apiRoot: "/api/v3",
    status: { appName: "Sonarr", version: "4.0.14", instanceName: "Sonarr" },
    rootFolders: [{ id: 1, path: "/tv", accessible: true }],
    downloadClients: [],
    indexers: [],
    remotePathMappings: [],
    applications: [],
    truncated: [],
    notes: [],
    ...overrides,
  };
}

function qbt(overrides: Partial<ArrDownloadClient> = {}): ArrDownloadClient {
  return {
    id: 1,
    name: "qBittorrent",
    implementation: "QBittorrent",
    implementationName: "qBittorrent",
    enabled: true,
    protocol: "torrent",
    fields: {
      host: "192.168.1.20",
      port: 8080,
      useSsl: false,
      username: "admin",
      password: ARR_FIELD_MASK,
      tvCategory: "tv-sonarr",
    },
    ...overrides,
  };
}

function torznab(overrides: Partial<ArrIndexer> = {}): ArrIndexer {
  return {
    id: 3,
    name: "Tracker",
    implementation: "Torznab",
    implementationName: "Torznab",
    definitionName: null,
    enabled: true,
    protocol: "torrent",
    privacy: null,
    fields: {
      baseUrl: "https://tracker.example",
      apiPath: "/api",
      apiKey: ARR_FIELD_MASK,
    },
    ...overrides,
  };
}

function prowlarrSnapshot(indexers: readonly ArrIndexer[]): ArrSnapshot {
  return {
    ...sonarrSnapshot(),
    kind: "prowlarr",
    baseUrl: "http://192.168.1.10:9696",
    apiRoot: "/api/v1",
    status: { appName: "Prowlarr", version: "1.2", instanceName: "Prowlarr" },
    rootFolders: [],
    indexers,
  };
}

function torrentleech(overrides: Partial<ArrIndexer> = {}): ArrIndexer {
  return {
    id: 7,
    name: "TorrentLeech",
    implementation: "Cardigann",
    implementationName: "TorrentLeech",
    definitionName: "torrentleech",
    enabled: true,
    protocol: "torrent",
    privacy: "private",
    fields: { username: "someone", password: ARR_FIELD_MASK },
    ...overrides,
  };
}

function context(overrides: Partial<ArrPlanContext> = {}): ArrPlanContext {
  return {
    choices: defaultArrChoices(),
    existing: [],
    currentRoots: {},
    currentMediaEnabled: { music: true, movie: true, tv: true },
    fsCandidates: [
      { path: "/media", writable: true },
      { path: "/media/tv", writable: true },
    ],
    ...overrides,
  };
}

test("a client base URL keeps the scheme, port and path the app declared", () => {
  assert.equal(
    composeClientBaseUrl({ host: "qbt.lan", port: 8080, useSsl: false, urlBase: "/qbt" }),
    "http://qbt.lan:8080/qbt",
  );
  assert.equal(
    composeClientBaseUrl({ host: "qbt.lan", port: 443, useSsl: true }),
    "https://qbt.lan:443",
  );
  assert.equal(
    composeClientBaseUrl({ host: "aria.lan", port: 6800, useSsl: false, rpcPath: "jsonrpc" }),
    "http://aria.lan:6800/jsonrpc",
  );
  assert.equal(composeClientBaseUrl({}), "");
});

test("an indexer URL is its base URL plus the API path it declared", () => {
  assert.equal(
    composeIndexerBaseUrl({ baseUrl: "https://tracker.example/", apiPath: "/api" }),
    "https://tracker.example/api",
  );
  assert.equal(composeIndexerBaseUrl({ baseUrl: "https://tracker.example" }), "https://tracker.example");
});

test("a root is an exact match, a unique basename, or nothing", () => {
  const candidates = [
    { path: "/media", writable: true },
    { path: "/media/tv", writable: true },
    { path: "/other/tv", writable: true },
  ];
  assert.deepEqual(suggestRoot("/media", candidates), { to: "/media", exists: true, match: "exact" });
  // Two basename matches are not a mapping; the person must pick one.
  assert.deepEqual(suggestRoot("/tv", candidates), { to: "", exists: false, match: "none" });
  assert.deepEqual(suggestRoot("/movies", candidates), { to: "", exists: false, match: "none" });
  assert.deepEqual(
    suggestRoot("/tv", [{ path: "/media/tv", writable: true }]),
    { to: "/media/tv", exists: true, match: "basename" },
  );
});

test("a long source name still yields a provider id the store accepts", () => {
  const snapshot = sonarrSnapshot({
    downloadClients: [qbt({ name: "q".repeat(200) })],
  });

  const plan = planArrImport(snapshot, context());
  const providerId = plan.clients[0]?.providerId ?? "";

  assert.ok(providerId.length > 0);
  assert.ok(
    providerId.length <= PROVIDER_ID_MAX_LENGTH,
    `${providerId.length} characters is longer than the store accepts`,
  );
});

test("a row that is already here asks for no secret again", () => {
  const snapshot = sonarrSnapshot({ downloadClients: [qbt()], indexers: [torznab()] });
  const existing: ArrExistingProvider[] = [
    {
      id: "qbittorrent-192-168-1-20-8080",
      kind: "download-client",
      implementation: "qbittorrent",
      enabled: true,
      settings: { baseUrl: "http://192.168.1.20:8080" },
    },
    {
      id: "torznab-tracker",
      kind: "site",
      implementation: "torznab",
      enabled: true,
      settings: { baseUrl: "https://tracker.example/api" },
    },
  ];

  const plan = planArrImport(snapshot, context({ existing }));

  assert.equal(plan.clients[0]?.action, "already");
  assert.deepEqual(plan.clients[0]?.needs, []);
  assert.equal(plan.indexers[0]?.action, "already");
  assert.deepEqual(plan.indexers[0]?.needs, []);
  assert.deepEqual(plan.needs, [], "nothing to ask for when nothing will be created");
});

test("a Sonarr plan names the root, the switch, the client and the indexer it cannot finish", () => {
  const snapshot = sonarrSnapshot({
    downloadClients: [
      qbt(),
      {
        id: 2,
        name: "SABnzbd",
        implementation: "Sabnzbd",
        implementationName: "SABnzbd",
        enabled: true,
        protocol: "usenet",
        fields: { host: "sab", port: 8080, useSsl: false, apiKey: ARR_FIELD_MASK, tvCategory: "tv" },
      },
      {
        id: 9,
        name: "NZBGet",
        implementation: "Nzbget",
        implementationName: "NZBGet",
        enabled: true,
        protocol: "usenet",
        fields: { host: "nzbget", port: 6789 },
      },
    ],
    indexers: [
      torznab(),
      {
        id: 4,
        name: "Nyaa",
        implementation: "Nyaa",
        implementationName: "Nyaa",
        definitionName: "nyaa",
        enabled: true,
        protocol: "torrent",
        privacy: null,
        fields: {},
      },
    ],
  });

  const plan = planArrImport(snapshot, context());

  assert.deepEqual(plan.roots[0]?.key, "media.tv.library_root");
  assert.equal(plan.roots[0]?.to, "/media/tv");
  assert.equal(plan.roots[0]?.action, "set");
  assert.equal(plan.mediaTypes[0]?.action, "keep");

  const qbittorrent = plan.clients.find((entry) => entry.from === "qBittorrent");
  assert.ok(qbittorrent);
  assert.equal(qbittorrent.action, "skip", "a username with a masked password is required");
  assert.deepEqual(qbittorrent.settings, {
    baseUrl: "http://192.168.1.20:8080",
    username: "admin",
    category: "tv-sonarr",
  });
  assert.deepEqual(qbittorrent.needs, ["password"]);

  const sab = plan.clients.find((entry) => entry.from === "SABnzbd");
  assert.ok(sab);
  assert.equal(sab.action, "skip");
  assert.deepEqual(sab.needs, ["apiKey"]);

  const nzbget = plan.clients.find((entry) => entry.from === "NZBGet");
  assert.equal(nzbget, undefined, "an unsupported client is not a row");
  assert.ok(plan.skipped.some((entry) => entry.what === "NZBGet"));

  const tracker = plan.indexers.find((entry) => entry.name === "Tracker");
  assert.ok(tracker);
  assert.equal(tracker.action, "create-disabled");
  assert.deepEqual(tracker.needs, ["apiKey"]);
  assert.equal(tracker.baseUrl, "https://tracker.example/api");
  assert.ok(plan.skipped.some((entry) => entry.what === "Nyaa"));
  assert.ok(plan.needs.some((need) => need.itemKey === tracker.key && need.field === "apiKey"));
});

test("a supplied secret turns a skipped client into a create", () => {
  const choices = defaultArrChoices();
  const plan = planArrImport(
    sonarrSnapshot({ downloadClients: [qbt()] }),
    context({
      choices: {
        ...choices,
        secrets: { "sonarr:downloadClient:1": { password: "s3cret" } },
      },
    }),
  );
  const client = plan.clients[0];
  assert.equal(client?.action, "create");
  assert.deepEqual(client?.needs, []);
});

test("an existing row is already here, not a second one", () => {
  const existing: ArrExistingProvider[] = [
    {
      id: "qbt-1",
      kind: "download-client",
      implementation: "qbittorrent",
      enabled: true,
      settings: { baseUrl: "http://192.168.1.20:8080" },
    },
  ];
  const plan = planArrImport(
    sonarrSnapshot({ downloadClients: [qbt()] }),
    context({
      existing,
      choices: {
        ...defaultArrChoices(),
        secrets: { "sonarr:downloadClient:1": { password: "s3cret" } },
      },
    }),
  );
  assert.equal(plan.clients[0]?.action, "already");
  assert.equal(plan.clients[0]?.providerId, "qbt-1");
});

test("Prowlarr's enabled indexers become proxy rows that carry its key", () => {
  const snapshot: ArrSnapshot = {
    ...sonarrSnapshot(),
    kind: "prowlarr",
    baseUrl: "http://192.168.1.10:9696",
    apiRoot: "/api/v1",
    status: { appName: "Prowlarr", version: "1.2", instanceName: "Prowlarr" },
    rootFolders: [],
    indexers: [
      {
        id: 7,
        name: "1337x",
        implementation: "Cardigann",
        implementationName: "1337x",
        definitionName: "1337x",
        enabled: true,
        protocol: "torrent",
        privacy: "public",
        fields: {},
      },
      {
        id: 8,
        name: "NZBgeek",
        implementation: "Cardigann",
        implementationName: "NZBgeek",
        definitionName: "nzbgeek",
        enabled: true,
        protocol: "usenet",
        privacy: "private",
        fields: {},
      },
      {
        id: 0,
        name: "Test",
        implementation: "Cardigann",
        implementationName: "Test",
        definitionName: "test",
        enabled: true,
        protocol: "torrent",
        privacy: "public",
        fields: {},
      },
    ],
  };
  const plan = planArrImport(snapshot, context());
  assert.equal(plan.indexers.length, 2, "the id=0 test feed is not a real indexer");
  assert.ok(
    plan.skipped.some((entry) => entry.what === "Test"),
    "the test feed is reported as skipped, not silently dropped",
  );
  assert.deepEqual(
    plan.indexers.map((entry) => [entry.name, entry.implementation, entry.protocol, entry.viaProwlarr]),
    [
      ["1337x", "torznab", "torrent", true],
      ["NZBgeek", "newznab", "usenet", true],
    ],
  );
  assert.equal(plan.indexers[0]?.baseUrl, "http://192.168.1.10:9696/7/api");
  assert.deepEqual(plan.indexers[0]?.needs, []);
  assert.equal(plan.roots.length, 0);
});

test("a Prowlarr indexer this build ships a definition for plans a direct row", () => {
  const plan = planArrImport(prowlarrSnapshot([torrentleech()]), context());
  const indexer = plan.indexers[0];
  assert.ok(indexer, "TorrentLeech is a site this build knows");
  assert.equal(indexer.implementation, "torrentleech");
  assert.equal(indexer.definitionId, "torrentleech");
  assert.equal(indexer.viaProwlarr, false);
  assert.equal(indexer.baseUrl, "https://www.torrentleech.org");
  assert.equal(indexer.protocol, "torrent");
  assert.equal(indexer.privacy, "private");
  assert.deepEqual(indexer.needs, ["username", "password"]);
  assert.equal(indexer.action, "create-disabled", "the login is the person's, not Prowlarr's");
  assert.ok(plan.needs.some((need) => need.itemKey === indexer.key && need.field === "username"));
  assert.ok(plan.needs.some((need) => need.itemKey === indexer.key && need.field === "password"));
  assert.ok(
    !plan.needs.some((need) => need.field === "twoFactor"),
    "2FA is optional, so its absence is not a task",
  );
});

test("credentials supplied in the preview turn the direct row into a create", () => {
  const choices = defaultArrChoices();
  const plan = planArrImport(
    prowlarrSnapshot([torrentleech()]),
    context({
      choices: {
        ...choices,
        secrets: { "prowlarr:indexer:7": { username: "me", password: "hunter2" } },
      },
    }),
  );
  assert.equal(plan.indexers[0]?.action, "create");
  assert.deepEqual(plan.indexers[0]?.needs, []);
  assert.deepEqual(plan.needs, [], "nothing left to ask for");
});

test("an existing direct definition row is already here, keyed by its definitionId", () => {
  const plan = planArrImport(
    prowlarrSnapshot([torrentleech()]),
    context({
      existing: [
        {
          id: "torrentleech",
          kind: "site",
          implementation: "torrentleech",
          enabled: true,
          settings: { definitionId: "torrentleech" },
        },
      ],
    }),
  );
  assert.equal(plan.indexers[0]?.action, "already");
  assert.equal(plan.indexers[0]?.providerId, "torrentleech");
  assert.deepEqual(plan.indexers[0]?.needs, []);
});

test("a Prowlarr indexer this build has a named adapter for plans a direct row", () => {
  const plan = planArrImport(
    prowlarrSnapshot([
      torrentleech({
        name: "Knaben",
        implementationName: "Knaben",
        definitionName: "knaben",
        fields: {},
      }),
    ]),
    context(),
  );
  const indexer = plan.indexers[0];
  assert.ok(indexer, "Knaben is a built-in adapter");
  assert.equal(indexer.implementation, "knaben");
  assert.equal(indexer.definitionId, null);
  assert.equal(indexer.viaProwlarr, false, "the Prowlarr feed is not kept in the path");
  assert.equal(indexer.baseUrl, "");
  assert.deepEqual(indexer.settings, {});
  assert.deepEqual(indexer.needs, []);
  assert.equal(indexer.action, "create");
});

test("a Prowlarr indexer with no shipped definition stays a proxy row", () => {
  const plan = planArrImport(
    prowlarrSnapshot([
      torrentleech({
        id: 9,
        name: "SomeTracker",
        implementationName: "SomeTracker",
        definitionName: "sometracker",
        fields: {},
      }),
    ]),
    context(),
  );
  const indexer = plan.indexers[0];
  assert.equal(indexer?.viaProwlarr, true);
  assert.equal(indexer?.definitionId, null);
  assert.equal(indexer?.baseUrl, "http://192.168.1.10:9696/9/api");

  const nearMiss = planArrImport(
    prowlarrSnapshot([
      torrentleech({
        definitionName: "torrentleech-2",
        name: "TorrentLeech 2",
        implementationName: "TorrentLeech 2",
      }),
    ]),
    context(),
  ).indexers[0];
  assert.equal(nearMiss?.viaProwlarr, true, "a near miss is not a match");
  assert.equal(nearMiss?.definitionId, null);
});

test("apply writes settings through the planner and creates only the rows the plan kept", () => {
  const settings: unknown[] = [];
  const created: unknown[] = [];
  const writer: ArrImportWriter = {
    writeSettings(updates) {
      settings.push(...updates);
      return { ok: true, changed: updates.map((entry) => entry.key) };
    },
    createProvider(input) {
      created.push(input);
      return { id: input.id };
    },
  };

  const plan = planArrImport(
    sonarrSnapshot({
      downloadClients: [qbt()],
      indexers: [torznab()],
    }),
    context(),
  );
  const outcome = applyArrImport({
    plan,
    choices: defaultArrChoices(),
    writer,
    actor: "test",
    note: "imported from Sonarr 4.0.14",
  });

  assert.deepEqual(
    settings.map((entry) => (entry as { key: string }).key),
    ["media.tv.library_root"],
  );
  // The qBittorrent row is skipped because its password is required; the
  // Torznab key is optional, so that row is created disabled instead.
  assert.equal(created.length, 1);
  assert.equal((created[0] as { enabled: boolean }).enabled, false);
  assert.ok(outcome.items.some((entry) => entry.result === "skipped"));
  assert.equal(outcome.counts.set, 1);
  assert.equal(outcome.counts.created, 1);
});

test("a Prowlarr plan applies its proxy rows with the source key", () => {
  const created: { secrets?: Record<string, string> }[] = [];
  const writer: ArrImportWriter = {
    writeSettings() {
      return { ok: true, changed: [] };
    },
    createProvider(input) {
      created.push(input as { secrets?: Record<string, string> });
      return { id: input.id };
    },
  };
  const snapshot: ArrSnapshot = {
    ...sonarrSnapshot(),
    kind: "prowlarr",
    baseUrl: "http://192.168.1.10:9696",
    apiRoot: "/api/v1",
    indexers: [
      {
        id: 7,
        name: "1337x",
        implementation: "Cardigann",
        implementationName: "1337x",
        definitionName: "1337x",
        enabled: true,
        protocol: "torrent",
        privacy: "public",
        fields: {},
      },
    ],
  };
  const outcome = applyArrImport({
    plan: planArrImport(snapshot, context()),
    choices: defaultArrChoices(),
    writer,
    actor: "test",
    sourceKey: "prowlarr-key",
    note: "imported from Prowlarr 1.2",
  });
  assert.equal(created.length, 1);
  assert.deepEqual(created[0]?.secrets, { apiKey: "prowlarr-key" });
  assert.equal(outcome.counts.created, 1);
});

test("apply writes a direct definition row with the supplied secrets, never the mask", () => {
  type Created = {
    enabled?: boolean;
    settings?: Record<string, unknown>;
    secrets?: Record<string, string>;
  };
  const created: Created[] = [];
  const writer: ArrImportWriter = {
    writeSettings() {
      return { ok: true, changed: [] };
    },
    createProvider(input) {
      created.push(input as Created);
      return { id: input.id };
    },
  };
  const choices: ArrImportChoices = {
    ...defaultArrChoices(),
    secrets: { "prowlarr:indexer:7": { username: "me", password: "hunter2" } },
  };
  const outcome = applyArrImport({
    plan: planArrImport(prowlarrSnapshot([torrentleech()]), context({ choices })),
    choices,
    writer,
    actor: "test",
    sourceKey: "prowlarr-key",
    note: "imported from Prowlarr 1.2",
  });

  assert.equal(created.length, 1);
  assert.equal(created[0]?.enabled, true);
  assert.deepEqual(created[0]?.settings, { definitionId: "torrentleech" });
  assert.ok(
    !Object.hasOwn(created[0]?.settings ?? {}, "baseUrl"),
    "a definition row does not write a URL",
  );
  assert.deepEqual(created[0]?.secrets, { username: "me", password: "hunter2" });
  assert.ok(!JSON.stringify(created).includes(ARR_FIELD_MASK), "the mask is never copied");
  assert.equal(outcome.counts.created, 1);
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("the reader discovers the API root, sends the key as a header and normalises the resources", async () => {
  const seen: { url: string; key: string | null }[] = [];
  const fetchImpl = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const key = new Headers(init?.headers).get("x-api-key");
    seen.push({ url: url.pathname, key });
    switch (url.pathname) {
      case "/api/v3/system/status":
        return jsonResponse({ appName: "Sonarr", version: "4.0.14", instanceName: "Sonarr" });
      case "/api/v3/rootfolder":
        return jsonResponse([{ id: 1, path: "/tv", accessible: true }]);
      case "/api/v3/downloadclient":
        return jsonResponse([
          { id: 1, name: "qBittorrent", implementation: "QBittorrent", enable: true, protocol: "torrent", fields: [{ name: "host", value: "qbt" }] },
        ]);
      case "/api/v3/indexer":
        return jsonResponse([{ id: 2, name: "Tracker", implementation: "Torznab", enableRss: true, protocol: "torrent", fields: [] }]);
      case "/api/v3/remotepathmapping":
        return jsonResponse([]);
      default:
        return jsonResponse({ message: "not found" }, 404);
    }
  };

  const snapshot = await readArrSnapshot({
    kind: "sonarr",
    baseUrl: "http://192.168.1.10:8989",
    apiKey: "abc",
    fetch: fetchImpl,
  });

  assert.equal(snapshot.status.appName, "Sonarr");
  assert.equal(snapshot.apiRoot, "/api/v3");
  assert.equal(snapshot.rootFolders[0]?.path, "/tv");
  assert.equal(snapshot.downloadClients[0]?.fields["host"], "qbt");
  assert.equal(snapshot.indexers[0]?.enabled, true);
  assert.ok(seen.every((entry) => entry.key === "abc"));
  assert.deepEqual(seen.map((entry) => entry.url), [
    "/api/v3/system/status",
    "/api/v3/rootfolder",
    "/api/v3/downloadclient",
    "/api/v3/indexer",
    "/api/v3/remotepathmapping",
  ]);
});

test("a product that is not the requested kind is refused by name", async () => {
  const fetchImpl = async (input: string): Promise<Response> =>
    new URL(input).pathname.endsWith("system/status")
      ? jsonResponse({ appName: "Radarr" })
      : jsonResponse([]);

  await assert.rejects(
    readArrSnapshot({ kind: "sonarr", baseUrl: "http://192.168.1.10:8989", apiKey: "abc", fetch: fetchImpl }),
    (error: unknown) =>
      ArrImportError.is(error) &&
      error.code === "kind-mismatch" &&
      error.details["actual"] === "Radarr",
  );
});

test("a key the app refuses is a typed refusal, not a protocol failure", async () => {
  const fetchImpl = async (): Promise<Response> => jsonResponse({ message: "unauthorized" }, 401);
  await assert.rejects(
    readArrSnapshot({ kind: "sonarr", baseUrl: "http://192.168.1.10:8989", apiKey: "wrong", fetch: fetchImpl }),
    (error: unknown) => ArrImportError.is(error) && error.code === "key-refused",
  );
});

test("initialize.json is a key source only when it answers, and never on a sign-in", async () => {
  const found = await readArrInitialize({
    baseUrl: "http://192.168.1.10:8989",
    fetch: async () => jsonResponse({ apiKey: "abc", apiRoot: "/api/v3", version: "4" }),
  });
  assert.deepEqual(found, {
    ok: true,
    value: { apiKey: "abc", apiRoot: "/api/v3", version: "4", instanceName: "" },
  });

  const refused = await readArrInitialize({
    baseUrl: "http://192.168.1.10:8989",
    fetch: async () => jsonResponse({ message: "login" }, 401),
  });
  assert.deepEqual(refused, { ok: false, reason: "sign-in-required" });
});

test("a public IPv4 literal and a credential in the URL are refused before a request", () => {
  assert.throws(() => arrTarget("http://8.8.8.8:8989"), (error: unknown) =>
    ArrImportError.is(error) && error.code === "invalid-target",
  );
  assert.throws(() => arrTarget("http://user:pass@192.168.1.10:8989"), (error: unknown) =>
    ArrImportError.is(error) && error.code === "invalid-target",
  );
  assert.equal(arrTarget("http://192.168.1.10:8989").port, "8989");
  assert.equal(arrTarget("http://sonarr.lan:8989").hostname, "sonarr.lan");
});
