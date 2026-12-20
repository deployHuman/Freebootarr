import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(process.cwd(), ".tmp-contract-routes-"));
const pluginsDir = fs.mkdtempSync(path.join(process.cwd(), ".tmp-contract-plugins-"));
const uiDir = fs.mkdtempSync(path.join(process.cwd(), ".tmp-contract-ui-"));

process.env.OVERTURE_STATE_DIR = stateDir;
process.env.FREEBOOTARR_PLUGINS_DIR = pluginsDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;
delete process.env.JELLYFIN_URL;
delete process.env.JELLYFIN_API_KEY;

type Core = typeof import("@freebootarr/core");

let core: Core;
let apiServer: http.Server;
let uiServer: http.Server;
let apiBase: string;
let uiBase: string;
const logged: string[] = [];

function listen(server: http.Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
    });
  });
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

before(async () => {
  fs.writeFileSync(
    path.join(uiDir, "index.html"),
    "<!doctype html><title>contract shell</title>",
  );
  fs.writeFileSync(
    path.join(uiDir, "404.html"),
    "<!doctype html><title>contract missing</title>",
  );

  core = await import("@freebootarr/core");
  core.migrate();

  const policies = core.createPolicies();
  policies.tv.registerScorer(core.preferredGroupScorer({ id: "test.group", values: ["NTb"] }));

  const { createApp } = await import("../src/app.js");
  const apiApp = createApp({ policies, uiDir: null, log: (line) => logged.push(line) });
  const uiApp = createApp({ policies, uiDir });
  apiServer = http.createServer((request, response) => {
    void apiApp(request, response);
  });
  uiServer = http.createServer((request, response) => {
    void uiApp(request, response);
  });
  apiBase = await listen(apiServer);
  uiBase = await listen(uiServer);
});

after(async () => {
  await close(apiServer);
  await close(uiServer);
  core.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
  fs.rmSync(pluginsDir, { recursive: true, force: true });
  fs.rmSync(uiDir, { recursive: true, force: true });
});

interface Reply {
  status: number;
  headers: Headers;
  text: string;
  data: any;
}

async function call(base: string, route: string, init?: RequestInit): Promise<Reply> {
  const response = await fetch(`${base}${route}`, init);
  const text = await response.text();
  let data: any = null;
  try {
    data = JSON.parse(text) as unknown;
  } catch {
    data = null;
  }
  return { status: response.status, headers: response.headers, text, data };
}

function postBody(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  };
}

function assertErrorEnvelope(reply: Reply, label: string): void {
  assert.match(
    reply.headers.get("content-type") ?? "",
    /^application\/json/,
    `${label}: the error must be JSON`,
  );
  assert.equal(typeof reply.data, "object", `${label}: the body must be an object`);
  assert.notEqual(reply.data, null, `${label}: the body must not be null`);
  assert.equal(
    typeof reply.data.error,
    "object",
    `${label}: error must be an object, not a bare string`,
  );
  assert.notEqual(reply.data.error, null, `${label}: error must not be null`);
  assert.equal(typeof reply.data.error.message, "string", `${label}: error.message`);
  assert.ok(reply.data.error.message.trim().length > 0, `${label}: message must not be empty`);
  assert.ok(!reply.text.trimStart().startsWith("<"), `${label}: must not be an HTML page`);
}

const tvCandidate = {
  title: "Show",
  source: "web",
  resolution: "1080p",
  season: 1,
  episodes: [1, 2],
  releaseGroup: "NTb",
};

test("every failing request carries the error envelope", async () => {
  const cases: { label: string; route: string; init?: RequestInit; status: number }[] = [
    { label: "bad media type", route: "/api/decisions?mediaType=book", status: 400 },
    { label: "bad outcome", route: "/api/decisions?outcome=nope", status: 400 },
    { label: "unknown decision id", route: "/api/decisions/999999", status: 404 },
    { label: "unknown API route", route: "/api/definitely-not-a-route", status: 404 },
    {
      label: "malformed JSON",
      route: "/api/decisions",
      init: postBody("{ not json"),
      status: 400,
    },
    { label: "wrong method", route: "/api/evaluate", status: 405 },
    {
      label: "unknown wanted domain",
      route: "/api/wanted/run",
      init: postBody({ domainId: "nope.domain" }),
      status: 404,
    },
    {
      label: "settings validation",
      route: "/api/settings",
      init: {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ updates: [{ key: "not_a_setting", value: 1 }] }),
      },
      status: 400,
    },
  ];

  for (const entry of cases) {
    const reply = await call(apiBase, entry.route, entry.init);
    assert.equal(reply.status, entry.status, `${entry.label}: status`);
    assertErrorEnvelope(reply, entry.label);
  }
});

const methodTable: { path: string; allow: string }[] = [
  { path: "/health", allow: "GET" },
  { path: "/api", allow: "GET" },
  { path: "/api/features", allow: "GET" },
  { path: "/api/overview", allow: "GET" },
  { path: "/api/dashboard", allow: "GET" },
  { path: "/api/diagnostics", allow: "GET" },
  { path: "/api/logs", allow: "GET" },
  { path: "/api/logs/stats", allow: "GET" },
  { path: "/api/policies", allow: "GET" },
  { path: "/api/plugins", allow: "GET, POST" },
  { path: "/api/plugins/org.example.one", allow: "DELETE" },
  { path: "/api/plugins/org.example.one/activate", allow: "POST" },
  { path: "/api/plugins/org.example.one/deactivate", allow: "POST" },
  { path: "/api/plugins/org.example.one/analysis", allow: "GET" },
  { path: "/api/artwork/cache", allow: "GET" },
  { path: "/api/artwork/cache/fetch", allow: "POST" },
  { path: "/api/artwork/cache/prune", allow: "POST" },
  { path: "/api/settings", allow: "GET, PATCH" },
  { path: "/api/settings/history", allow: "GET" },
  { path: "/api/settings/min_score", allow: "DELETE" },
  { path: "/api/decisions", allow: "GET, POST" },
  { path: "/api/decisions/1", allow: "GET" },
  { path: "/api/events", allow: "GET" },
  { path: "/api/events/cleanup", allow: "GET" },
  { path: "/api/events/prune", allow: "POST" },
  { path: "/api/evaluate", allow: "POST" },
  { path: "/api/wanted/domains", allow: "GET" },
  { path: "/api/wanted", allow: "GET, POST" },
  { path: "/api/wanted/run", allow: "POST" },
  { path: "/api/wanted/wanted-abc/state", allow: "POST" },
  { path: "/api/wanted/wanted-abc", allow: "DELETE" },
  { path: "/api/integrations", allow: "GET, POST" },
  { path: "/api/integrations/abc/test", allow: "POST" },
  { path: "/api/integrations/abc/refresh", allow: "POST" },
  { path: "/api/integrations/abc/search", allow: "GET" },
  { path: "/api/integrations/abc", allow: "DELETE" },
  { path: "/api/qbit/abc/probe", allow: "GET" },
  { path: "/api/qbit/abc/categories", allow: "GET, POST" },
  { path: "/api/qbit/abc/category/ensure", allow: "POST" },
  { path: "/api/qbit/abc/queue", allow: "GET" },
  { path: "/api/qbit/abc/torrents/abc/category", allow: "POST" },
  { path: "/api/providers/abc/folders", allow: "GET, POST" },
  { path: "/api/search", allow: "GET" },
  { path: "/api/parse", allow: "GET, POST" },
  { path: "/api/metadata", allow: "GET" },
  { path: "/api/metadata/tmdb/search", allow: "GET" },
  { path: "/api/metadata/providers/tmdb/probe", allow: "POST" },
  { path: "/api/decide/comparator", allow: "GET" },
  { path: "/api/library", allow: "GET" },
  { path: "/api/library/stats", allow: "GET" },
  { path: "/api/library/1", allow: "GET" },
  { path: "/api/downloads/queue", allow: "GET" },
  { path: "/api/downloads/history", allow: "GET" },
  { path: "/api/downloads/grab-1", allow: "GET" },
];

test("every mounted route refuses a wrong method with 405 and lists the verbs it allows", async () => {
  for (const entry of methodTable) {
    const reply = await call(apiBase, entry.path, { method: "PUT" });
    assert.equal(reply.status, 405, `PUT ${entry.path}: status`);
    assert.equal(reply.headers.get("allow"), entry.allow, `PUT ${entry.path}: Allow`);
    assertErrorEnvelope(reply, `PUT ${entry.path}`);
  }
});

test("malformed JSON is 400 and an empty POST body is 400, never 500", async () => {
  const malformed = await call(apiBase, "/api/evaluate", postBody("{"));
  assert.equal(malformed.status, 400);
  assertErrorEnvelope(malformed, "malformed JSON");

  for (const route of ["/api/evaluate", "/api/decisions", "/api/wanted", "/api/wanted/run"]) {
    const empty = await call(apiBase, route, { method: "POST" });
    assert.equal(empty.status, 400, `empty POST ${route}`);
    assertErrorEnvelope(empty, `empty POST ${route}`);
  }
});

test("a body over the 1 MiB cap is 413", async () => {
  const oversized = JSON.stringify({
    mediaType: "tv",
    candidate: { title: "x".repeat(1024 * 1024) },
  });
  assert.ok(oversized.length > 1024 * 1024);

  const reply = await call(apiBase, "/api/evaluate", postBody(oversized));
  assert.equal(reply.status, 413);
  assertErrorEnvelope(reply, "oversize body");
  assert.match(reply.data.error.message, /larger than/);
});

test("settings writes are attributed to ui:local and cannot be overridden", async () => {
  const written = await call(apiBase, "/api/settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      updates: [{ key: "min_score", value: 0.31 }],
      actor: "ui:attacker",
    }),
  });
  assert.equal(written.status, 200);
  assert.equal(written.data.actor, undefined);
  const minScore = written.data.settings.find((setting: any) => setting.key === "min_score");
  assert.equal(minScore.updatedBy, "ui:local");

  const history = await call(apiBase, "/api/settings/history?key=min_score");
  assert.equal(history.data.changes[0].by, "ui:local");
  assert.equal(history.data.changes[0].after, 0.31);

  await call(apiBase, "/api/settings/min_score", { method: "DELETE" });
});

test("no integration or plugin response echoes a submitted apiKey or password", async () => {
  const apiKeySentinel = "sentinel-api-key-6c1f0d2b";
  const passwordSentinel = "sentinel-password-9ab3e2f1";
  const replies: { label: string; text: string }[] = [];

  const secret = (label: string, reply: Reply): void => {
    replies.push({ label, text: reply.text });
  };

  const jellyfin = await call(apiBase, "/api/integrations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      kind: "jellyfin",
      name: "Contract Jellyfin",
      baseUrl: "http://jelly.example:8096",
      apiKey: apiKeySentinel,
    }),
  });
  assert.equal(jellyfin.status, 201);
  secret("integration create", jellyfin);
  const jellyfinId = jellyfin.data.instance.id;

  const updated = await call(apiBase, "/api/integrations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: jellyfinId, apiKey: apiKeySentinel }),
  });
  assert.equal(updated.status, 200);
  secret("integration update", updated);

  const list = await call(apiBase, "/api/integrations");
  assert.equal(list.status, 200);
  secret("integration list", list);

  const badKind = await call(apiBase, "/api/integrations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      kind: "kodi",
      name: "Nope",
      baseUrl: "http://nope.example",
      apiKey: apiKeySentinel,
    }),
  });
  assert.equal(badKind.status, 400);
  secret("integration error", badKind);

  const qbit = await call(apiBase, "/api/integrations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      kind: "qbittorrent",
      name: "Contract qBittorrent",
      baseUrl: "http://qb.example:8080",
      apiKey: passwordSentinel,
    }),
  });
  assert.equal(qbit.status, 201);
  secret("qbit create", qbit);
  assert.equal(qbit.data.instance.secretLabel, "password");

  const qbitList = await call(apiBase, "/api/integrations");
  secret("integration list with qbit", qbitList);

  const bundle = {
    "plugin.json": JSON.stringify({
      id: "org.example.contract",
      name: "Contract plugin",
      version: "1.0.0",
      coreApi: core.CORE_API,
      entry: "main.js",
      kinds: ["scorer"],
      mediaTypes: ["movie"],
      components: ["contract_component"],
    }),
    "main.js": "export const value = 1;\n",
  };

  const installed = await call(apiBase, "/api/plugins", postBody({ files: bundle }));
  assert.equal(installed.status, 201);
  secret("plugin install", installed);

  const plugins = await call(apiBase, "/api/plugins");
  assert.equal(plugins.status, 200);
  secret("plugin list", plugins);

  const analysis = await call(apiBase, "/api/plugins/org.example.contract/analysis");
  assert.equal(analysis.status, 200);
  secret("plugin analysis", analysis);

  const removedPlugin = await call(apiBase, "/api/plugins/org.example.contract", {
    method: "DELETE",
  });
  assert.equal(removedPlugin.status, 200);
  secret("plugin remove", removedPlugin);

  const removedJellyfin = await call(apiBase, `/api/integrations/${jellyfinId}`, {
    method: "DELETE",
  });
  secret("integration remove", removedJellyfin);

  for (const reply of replies) {
    assert.equal(
      reply.text.includes(apiKeySentinel),
      false,
      `${reply.label} leaked the submitted apiKey`,
    );
    assert.equal(
      reply.text.includes(passwordSentinel),
      false,
      `${reply.label} leaked the submitted password`,
    );
  }
});

test("an unknown API route is JSON 404 while an unknown page serves the exported 404 page", async () => {
  const missing = await call(apiBase, "/api/not-a-real-route");
  assert.equal(missing.status, 404);
  assertErrorEnvelope(missing, "unknown API route");
  assert.match(missing.data.error.message, /not found/);

  const page = await call(uiBase, "/some/deep/client/route");
  assert.equal(page.status, 404);
  assert.match(page.headers.get("content-type") ?? "", /text\/html/);
  assert.match(page.text, /<title>contract missing<\/title>/);
  assert.doesNotMatch(page.text, /<title>contract shell<\/title>/);

  const apiWithUi = await call(uiBase, "/api/not-a-real-route");
  assert.equal(apiWithUi.status, 404);
  assertErrorEnvelope(apiWithUi, "unknown API route with a UI mounted");
});

test("record: true requires subjectKind and subjectId", async () => {
  const noKind = await call(
    apiBase,
    "/api/evaluate",
    postBody({ mediaType: "tv", candidate: tvCandidate, record: true, subjectId: "eval-missing-kind" }),
  );
  assert.equal(noKind.status, 400);
  assert.match(noKind.data.error.message, /subjectKind/);

  const noId = await call(
    apiBase,
    "/api/evaluate",
    postBody({ mediaType: "tv", candidate: tvCandidate, record: true, subjectKind: "episode" }),
  );
  assert.equal(noId.status, 400);
  assert.match(noId.data.error.message, /subjectId/);

  const none = await call(apiBase, "/api/decisions?subjectId=eval-missing-kind");
  assert.deepEqual(none.data.decisions, [], "a refused record must not write");
});

test("record: true writes exactly one decision whose quality matches the response rating", async () => {
  const subjectId = "eval-recorded-1";
  const before = await call(apiBase, `/api/decisions?subjectId=${subjectId}`);
  assert.deepEqual(before.data.decisions, []);

  const recorded = await call(
    apiBase,
    "/api/evaluate",
    postBody({
      mediaType: "tv",
      candidate: tvCandidate,
      record: true,
      subjectKind: "episode",
      subjectId,
    }),
  );

  assert.equal(recorded.status, 201);
  assert.equal(recorded.data.rating.rank, 7);
  assert.equal(recorded.data.decision.quality.rank, recorded.data.rating.rank);
  assert.equal(recorded.data.decision.quality.label, recorded.data.rating.label);
  assert.equal(recorded.data.decision.quality.raterId, recorded.data.rating.raterId);
  assert.equal(recorded.data.decision.quality.raterVersion, recorded.data.rating.raterVersion);

  const after = await call(apiBase, `/api/decisions?subjectId=${subjectId}`);
  assert.equal(after.data.decisions.length, 1);
  assert.equal(after.data.decisions[0].id, recorded.data.decision.id);
});

test("components present implies a finite score and empty components implies null", async () => {
  const scored = await call(
    apiBase,
    "/api/evaluate",
    postBody({
      mediaType: "tv",
      candidate: tvCandidate,
      record: true,
      subjectKind: "episode",
      subjectId: "eval-scored-1",
    }),
  );
  assert.equal(scored.status, 201);
  assert.equal(scored.data.rating.components.preferred_group, 1);
  assert.equal(scored.data.decision.components.preferred_group, 1);
  assert.equal(typeof scored.data.decision.score, "number");
  assert.ok(Number.isFinite(scored.data.decision.score));

  const unscored = await call(
    apiBase,
    "/api/evaluate",
    postBody({
      mediaType: "movie",
      candidate: { title: "Film", source: "web", resolution: "1080p" },
      record: true,
      subjectKind: "movie",
      subjectId: "eval-unscored-1",
    }),
  );
  assert.equal(unscored.status, 201);
  assert.deepEqual(unscored.data.rating.components, {});
  assert.equal(unscored.data.decision.components, null);
  assert.equal(unscored.data.decision.score, null);
});
