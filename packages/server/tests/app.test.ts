import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-server-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("@freebootarr/core");

let core: Core;
let server: http.Server;
let base: string;

const candidate = {
  title: "Show",
  source: "web",
  resolution: "1080p",
  season: 1,
  episodes: [1, 2],
  releaseGroup: "NTb",
};

before(async () => {
  core = await import("@freebootarr/core");
  core.migrate();

  const policies = core.createPolicies();
  policies.tv.registerScorer(
    core.preferredGroupScorer({ id: "test.group", values: ["NTb"] }),
  );

  const { createApp } = await import("../src/app.js");
  const app = createApp({ policies, uiDir: null });
  server = http.createServer((request, response) => {
    void app(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  const address = server.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  core.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

async function call(
  route: string,
  init?: RequestInit,
): Promise<{ status: number; data: any }> {
  const response = await fetch(`${base}${route}`, init);
  const data = (await response.json());
  return { status: response.status, data };
}

function post(route: string, body: unknown): Promise<{ status: number; data: any }> {
  return call(route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("health reports the schema version", async () => {
  const { status, data } = await call("/health");

  assert.equal(status, 200);
  assert.equal(data.ok, true);
  assert.equal(data.schema, core.LATEST_VERSION);
});

test("the policy registry is visible per media type", async () => {
  const { status, data } = await call("/api/policies");

  assert.equal(status, 200);
  assert.equal(data.policies.length, 3);

  const tv = data.policies.find((policy: any) => policy.mediaType === "tv");
  assert.equal(tv.activeRater, "tv.quality");
  assert.ok(tv.validators.some((validator: any) => validator.id === "tv.episode-identity"));
  assert.ok(tv.scorers.some((scorer: any) => scorer.component === "preferred_group"));
});

test("evaluate rates and validates without recording", async () => {
  const { status, data } = await post("/api/evaluate", { mediaType: "tv", candidate });

  assert.equal(status, 200);
  assert.equal(data.validation.outcome, "approved");
  assert.equal(data.validation.gate, null);
  assert.equal(data.rating.label, "WEB 1080p");
  assert.equal(data.rating.rank, 7);
  assert.equal(data.rating.components.preferred_group, 1);
});

test("evaluate with record stores the decision, quality and weighted score", async () => {
  const { status, data } = await post("/api/evaluate", {
    mediaType: "tv",
    candidate,
    record: true,
    subjectKind: "episode",
    subjectId: "tv-s1e1",
    action: "grab",
    weights: { preferred_group: 2 },
  });

  assert.equal(status, 201);
  assert.equal(data.decision.outcome, "approved");
  assert.equal(data.decision.quality.label, "WEB 1080p");
  assert.equal(data.decision.quality.rank, 7);
  assert.equal(data.decision.components.preferred_group, 1);
  assert.equal(data.decision.score, 2);

  const listed = await call("/api/decisions?subjectId=tv-s1e1");
  assert.equal(listed.data.decisions.length, 1);
  assert.equal(listed.data.decisions[0].id, data.decision.id);
});

test("an unknown quality is rejected and recorded with its gate", async () => {
  const { status, data } = await post("/api/evaluate", {
    mediaType: "tv",
    candidate: { title: "Show", season: 1, episodes: [1] },
    record: true,
    subjectKind: "episode",
    subjectId: "tv-unknown",
  });

  assert.equal(status, 201);
  assert.equal(data.validation.outcome, "rejected");
  assert.equal(data.validation.gate, "quality_unknown");
  assert.equal(data.decision.outcome, "rejected");
  assert.equal(data.decision.gate, "quality_unknown");
  assert.equal(data.decision.quality.rank, -1);
});

test("a recorded decision can be queried by any reason, not just the primary gate", async () => {
  const created = await post("/api/decisions", {
    mediaType: "music",
    subjectKind: "release",
    subjectId: "reason-1",
    action: "grab",
    outcome: "rejected",
    reasons: [
      { code: "size_above_max", severity: "reject", message: "too large" },
      { code: "language_not_allowed", severity: "reject", message: "wrong language" },
    ],
  });

  assert.equal(created.status, 201);
  assert.equal(created.data.decision.gate, "size_above_max");
  assert.equal(created.data.decision.reasons.length, 2);

  const found = await call("/api/decisions?reasonCode=language_not_allowed&subjectId=reason-1");
  assert.equal(found.data.decisions.length, 1);
});

test("a decision is readable by id and a missing one is 404", async () => {
  const created = await post("/api/decisions", {
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "movie-1",
    action: "grab",
    outcome: "approved",
  });
  const id = created.data.decision.id;

  const one = await call(`/api/decisions/${id}`);
  assert.equal(one.status, 200);
  assert.equal(one.data.decision.id, id);

  const missing = await call("/api/decisions/999999");
  assert.equal(missing.status, 404);
});

test("recorded decisions appear on the event feed", async () => {
  const { status, data } = await call("/api/events?type=decision.recorded");

  assert.equal(status, 200);
  assert.ok(data.events.length >= 1);
  assert.equal(data.events[0].type, "decision.recorded");
});

test("the event feed filters by class and decision payload fields", async () => {
  const created = await post("/api/decisions", {
    mediaType: "music",
    subjectKind: "release",
    subjectId: "event-filter-1",
    action: "grab",
    outcome: "rejected",
    gate: "language_not_allowed",
    reasons: [
      {
        code: "language_not_allowed",
        severity: "reject",
        message: "wrong language",
      },
    ],
    release: { indexerId: "event-indexer", guid: "event-filter-guid" },
  });
  assert.equal(created.status, 201);
  const releaseIdentity = created.data.decision.release.identity as string;
  assert.ok(releaseIdentity.length > 0);

  const matched = await call(
    "/api/events?eventClass=decisions&outcome=rejected&gate=language_not_allowed" +
      `&reasonCode=language_not_allowed&releaseIdentity=${encodeURIComponent(releaseIdentity)}` +
      "&subjectId=event-filter-1",
  );
  assert.equal(matched.status, 200);
  assert.equal(matched.data.events.length, 1);
  assert.equal(matched.data.events[0].subjectId, "event-filter-1");

  const classes = await call("/api/events?eventClass=decisions&limit=100");
  assert.ok(classes.data.events.every((event: any) => event.type.startsWith("decision.") || event.type.startsWith("discover.")));

  for (const [route, message] of [
    ["/api/events?eventClass=nope", /eventClass/],
    ["/api/events?outcome=nope", /outcome/],
    ["/api/events?gate=nope", /gate/],
    ["/api/events?reasonCode=nope", /reasonCode/],
    ["/api/events?releaseIdentity=", /releaseIdentity/],
  ] as const) {
    const response = await call(route);
    assert.equal(response.status, 400, route);
    assert.match(response.data.error.message, message);
  }
});

test("bad input is a 400, an unknown route is a 404 and a wrong method is a 405", async () => {
  const invalidJson = await call("/api/decisions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{ not json",
  });
  assert.equal(invalidJson.status, 400);

  const badMediaType = await call("/api/decisions?mediaType=book");
  assert.equal(badMediaType.status, 400);

  const unknownRoute = await call("/nope");
  assert.equal(unknownRoute.status, 404);

  const wrongMethod = await call("/api/evaluate");
  assert.equal(wrongMethod.status, 405);
});

test("a request body over the configured bound is 413 on the real route", async () => {
  const bound = core.CONFIG.http.maxRequestBytes.default;
  const oversized = JSON.stringify({ mediaType: "tv", candidate: { title: "x".repeat(bound) } });
  assert.ok(Buffer.byteLength(oversized) > bound, "the fixture must actually exceed the bound");

  const { status, data } = await call("/api/evaluate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: oversized,
  });

  assert.equal(status, 413);
  assert.match(data.error.message, /request body/);
  assert.match(data.error.message, new RegExp(String(bound)));
  assert.match(data.error.message, /http\.maxRequestBytes/);
});

test("features declare a status and a blocker for everything unfinished", async () => {
  const { status, data } = await call("/api/features");

  assert.equal(status, 200);
  assert.ok(data.features.length > 10);
  assert.equal(data.counts.ready + data.counts.partial + data.counts.planned, data.features.length);

  const ids = new Set<string>();
  for (const feature of data.features) {
    assert.ok(!ids.has(feature.id), `duplicate feature id ${feature.id}`);
    ids.add(feature.id);
    assert.ok(["ready", "partial", "planned"].includes(feature.status));
    if (feature.status === "planned") {
      assert.ok(feature.blockedBy, `${feature.id} is planned without a blocker`);
    }
  }

  const host = data.features.find((feature: any) => feature.id === "plugins.host");
  assert.equal(host.status, "ready");
  assert.equal(host.blockedBy, undefined, "a ready row has no blocker");
});

test("overview aggregates the record, the feed and the policies", async () => {
  const { status, data } = await call("/api/overview");

  assert.equal(status, 200);
  assert.equal(data.schema, core.LATEST_VERSION);
  assert.equal(typeof data.decisions.total, "number");
  assert.ok(Array.isArray(data.decisions.byGate));
  assert.ok(Array.isArray(data.decisions.byReasonCode));
  assert.equal(data.policies.length, 3);
  assert.ok(data.events.total > 0);
  assert.ok(data.features.ready > 0);
});

test("diagnostics report the applied and latest schema and the database path", async () => {
  const { status, data } = await call("/api/diagnostics");

  assert.equal(status, 200);
  assert.equal(data.system.schema, core.LATEST_VERSION);
  assert.equal(data.system.latestSchema, core.LATEST_VERSION);
  assert.equal(data.system.pending, false);
  assert.ok(data.system.dbPath.endsWith("app.db"));
  assert.equal(data.system.migrations.length, core.LATEST_VERSION);
  assert.ok(
    data.system.migrations.every((migration: { applied: unknown }) => migration.applied === true),
    "a migrated database reports every shipped migration as applied",
  );
  assert.match(String(data.system.sqliteVersion), /^\d+\.\d+\.\d+$/);
  assert.equal(typeof data.runtime?.container, "boolean");
  assert.equal(typeof data.runtime?.dockerDesktop, "boolean");
  assert.ok(Array.isArray(data.runtime?.evidence));
  assert.ok(Array.isArray(data.metadataCache), "the payload cache reports one row per provider");
});

test("settings describe defaults, expose leaves and attribute writes to the transport", async () => {
  const { status, data } = await call("/api/settings");

  assert.equal(status, 200);
  assert.ok(Array.isArray(data.settings));
  assert.ok(data.leafKeys.includes("min_score"));
  assert.equal(data.actor, "ui:local");

  const minScore = data.settings.find((setting: any) => setting.key === "min_score");
  assert.equal(minScore.isOverride, false);
  assert.equal(minScore.value, 0.15);
});

test("a settings write is validated, audited and reversible", async () => {
  const written = await call("/api/settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ updates: [{ key: "min_score", value: 0.42, note: "test" }] }),
  });

  assert.equal(written.status, 200);
  assert.deepEqual(written.data.changed, ["min_score"]);
  const stored = written.data.settings.find((setting: any) => setting.key === "min_score");
  assert.equal(stored.value, 0.42);
  assert.equal(stored.isOverride, true);
  assert.equal(stored.updatedBy, "ui:local");

  const history = await call("/api/settings/history?key=min_score");
  assert.equal(history.data.changes[0].key, "min_score");
  assert.equal(history.data.changes[0].after, 0.42);

  const reset = await call("/api/settings/min_score", { method: "DELETE" });
  assert.equal(reset.status, 200);
  assert.equal(reset.data.reset, true);
  const restored = reset.data.settings.find((setting: any) => setting.key === "min_score");
  assert.equal(restored.value, 0.15);
  assert.equal(restored.isOverride, false);

  const missing = await call("/api/settings/min_score", { method: "DELETE" });
  assert.equal(missing.status, 404);
});

test("an invalid settings write persists nothing and names every error", async () => {
  const refused = await call("/api/settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      updates: [{ key: "min_score", value: 99 }],
    }),
  });

  assert.equal(refused.status, 400);
  assert.ok(Array.isArray(refused.data.error.details));
  assert.ok(
    refused.data.error.details.some(
      (error: any) => error.path === "min_score" && /between 0 and 10/.test(error.message),
    ),
    JSON.stringify(refused.data.error.details),
  );

  const unknownKey = await call("/api/settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ updates: [{ key: "not_a_setting", value: 1 }] }),
  });
  assert.equal(unknownKey.status, 400);
  assert.ok(unknownKey.data.error.details.some((error: any) => error.path === "not_a_setting"));

  const after = await call("/api/settings");
  const minScore = after.data.settings.find((setting: any) => setting.key === "min_score");
  assert.equal(minScore.isOverride, false, "a refused batch must not write");
});

test("plugins are discovered from an empty directory without failing", async () => {
  const { status, data } = await call("/api/plugins");

  assert.equal(status, 200);
  assert.ok(Array.isArray(data.plugins));
});

test("/api is a machine-readable index and an unknown API route is JSON 404", async () => {
  const index = await call("/api");
  assert.equal(index.status, 200);
  assert.ok(index.data.endpoints.includes("/api/features"));

  const missing = await call("/api/nope");
  assert.equal(missing.status, 404);
  assert.match(missing.data.error.message, /not found/);
});

test("logs are queryable and filterable, and a bad level is a 400", async () => {
  const logger = core.createLogger({ module: "test.logs", level: "info" });
  logger.info("a visible line", { some: "context" });
  logger.debug("a filtered line");
  await core.flushLogs();

  const all = await call("/api/logs?limit=50");
  assert.equal(all.status, 200);
  assert.ok(all.data.logs.length >= 1);

  const record = all.data.logs.find((entry: any) => entry.message === "a visible line");
  assert.ok(record, "the info line must be stored");
  assert.equal(record.module, "test.logs");
  assert.equal(record.level, "info");
  assert.ok(record.source.file !== null, "the source file must be captured");

  const filtered = await call("/api/logs?level=warn&limit=50");
  assert.equal(filtered.status, 200);
  assert.ok(
    filtered.data.logs.every((entry: any) => entry.level === "warn"),
    "a level filter must exclude lower levels",
  );

  const stats = await call("/api/logs/stats");
  assert.equal(stats.status, 200);
  assert.ok(typeof stats.data.total === "number");

  const invalid = await call("/api/logs?level=verbose");
  assert.equal(invalid.status, 400);
});

test("a large JSON read is compressed for a client that accepts it", async () => {
  const compressed = await fetch(`${base}/api/features`, {
    headers: { "accept-encoding": "gzip" },
  });
  assert.equal(compressed.status, 200);
  assert.equal(compressed.headers.get("content-encoding"), "gzip");
  assert.match(compressed.headers.get("vary") ?? "", /accept-encoding/);
  const body = (await compressed.json()) as { features?: unknown };
  assert.ok(Array.isArray(body.features), "the decoded body is the same document");

  const raw = await fetch(`${base}/api/features`, {
    headers: { "accept-encoding": "identity" },
  });
  assert.equal(raw.headers.get("content-encoding"), null);
});

test("a small JSON body stays identity", async () => {
  const response = await fetch(`${base}/api/auth/status`, {
    headers: { "accept-encoding": "gzip, br" },
  });
  assert.equal(response.headers.get("content-encoding"), null);
});
