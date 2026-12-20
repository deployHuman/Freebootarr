import { test, after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  INTEGRATION_ERROR_KINDS,
  IntegrationConfigStore,
  IntegrationError,
  normaliseBaseUrl,
} from "../src/integrations/index.js";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), ".integrations-test-"));
process.env.OVERTURE_STATE_DIR = stateDir;
process.env.FREEBOOTARR_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("../src/index.js");
let core: Core;

before(async () => {
  core = await import("../src/index.js");
  core.migrate();
});

beforeEach(() => {
  core.closeDb();
  process.env.OVERTURE_DB = path.join(fs.mkdtempSync(path.join(stateDir, "case-")), "app.db");
  core.migrate();
});

after(() => {
  core.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function makeStore(
  options: {
    env?: Readonly<Record<string, string | undefined>>;
  } = {},
): IntegrationConfigStore {
  return new IntegrationConfigStore({
    env: options.env ?? {},
    clock: () => "2026-12-04T12:00:00.000Z",
  });
}

function rawRows(): { id: string; secret_envelope: string }[] {
  return core.db()
    .prepare("SELECT id, secret_envelope FROM integrations ORDER BY id")
    .all() as unknown as { id: string; secret_envelope: string }[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

test("base URLs are trimmed, http(s) only, and stripped of a trailing slash", () => {
  assert.equal(normaliseBaseUrl("  http://Jellyfin.LAN:8096/  "), "http://jellyfin.lan:8096");
  assert.equal(normaliseBaseUrl("https://media.example/jellyfin/"), "https://media.example/jellyfin");
  assert.equal(normaliseBaseUrl("http://media.example"), "http://media.example");
});

test("base URLs refuse the web interface, credentials and non-http schemes", () => {
  const refused = [
    "http://media.example/web",
    "http://media.example/jellyfin/web/index.html",
    "http://media.example/%77eb",
    "http://media.example/emby",
    "http://user:secret@media.example:8096",
    "https://user@media.example",
    "ftp://media.example",
    "not a url",
    "http://media.example/jellyfin?apikey=secret",
  ];

  for (const value of refused) {
    assert.throws(
      () => normaliseBaseUrl(value),
      (error: unknown) => IntegrationError.is(error) && error.kind === "invalid",
      value,
    );
  }
});

test("the error taxonomy is closed and carries retry evidence only when given", () => {
  assert.deepEqual([...INTEGRATION_ERROR_KINDS], [
    "auth",
    "unavailable",
    "rate-limited",
    "invalid",
    "not-found",
  ]);

  const limited = new IntegrationError("rate-limited", "slow down", { retryAfterMs: 2_500 });
  assert.equal(IntegrationError.is(limited), true);
  assert.equal(limited.kind, "rate-limited");
  assert.equal(limited.retryAfterMs, 2_500);
  assert.equal(new IntegrationError("unavailable", "down").retryAfterMs, null);
  assert.equal(IntegrationError.is(new Error("plain")), false);
});

test("a stored instance round-trips without its key ever appearing in a view", () => {
  const store = makeStore();
  const added = store.add(
    {
      kind: "jellyfin",
      name: "Living room",
      baseUrl: "http://jelly.lan:8096/",
      apiKey: "super-secret-key",
    },
    "ui:local",
  );

  assert.match(added.id, UUID);
  assert.equal(added.kind, "jellyfin");
  assert.equal(added.baseUrl, "http://jelly.lan:8096");
  assert.equal(added.enabled, true);
  assert.equal(added.hasApiKey, true);
  assert.equal(added.source, "stored");
  assert.equal("apiKey" in added, false);
  assert.equal(JSON.stringify(store.list()).includes("super-secret-key"), false);
  assert.equal(JSON.stringify(store.get(added.id)).includes("super-secret-key"), false);
  assert.equal(store.hasApiKey(added.id), true);
  assert.equal(store.apiKeyFor(added.id), "super-secret-key");

  const rows = rawRows();
  assert.equal(rows.length, 1);
  assert.match(rows[0]?.secret_envelope ?? "", /^freebootarr:v2:/);
  assert.equal(rows[0]?.secret_envelope.includes("super-secret-key"), false);

  const reopened = new IntegrationConfigStore({ env: {} });
  const view = reopened.get(added.id);
  assert.deepEqual(view, added);
  assert.equal(reopened.apiKeyFor(added.id), "super-secret-key");
});

test("the instance carries non-secret username and category, and labels its secret slot", () => {
  const store = makeStore();
  const qbittorrent = store.add(
    {
      kind: "qbittorrent",
      name: "qBittorrent",
      baseUrl: "http://qb.lan:8080",
      apiKey: "qb-password",
      username: "admin",
      category: "freebootarr",
    },
    "ui:local",
  );

  assert.equal(qbittorrent.kind, "qbittorrent");
  assert.equal(qbittorrent.username, "admin");
  assert.equal(qbittorrent.category, "freebootarr");
  assert.equal(qbittorrent.hasApiKey, true);
  assert.equal(qbittorrent.secretLabel, "password");
  assert.equal("apiKey" in qbittorrent, false);
  assert.equal(JSON.stringify(qbittorrent).includes("qb-password"), false);

  const jellyfin = store.add(
    {
      kind: "jellyfin",
      name: "Jellyfin",
      baseUrl: "http://jelly.lan:8096",
      apiKey: "jelly-secret",
      username: "family",
    },
    "ui:local",
  );
  assert.equal(jellyfin.username, "family");
  assert.equal(jellyfin.secretLabel, "api-key");
  assert.equal("category" in jellyfin, false);
  assert.equal(JSON.stringify(jellyfin).includes("jelly-secret"), false);

  const updated = store.update(
    qbittorrent.id,
    { username: "operator", category: "" },
    "ui:local",
  );
  assert.equal(updated.username, "operator");
  assert.equal("category" in updated, false);
  assert.equal(updated.secretLabel, "password");
  assert.equal(store.apiKeyFor(qbittorrent.id), "qb-password");

  const reopened = new IntegrationConfigStore({ env: {} });
  assert.deepEqual(reopened.get(qbittorrent.id), updated);
  assert.equal(reopened.apiKeyFor(qbittorrent.id), "qb-password");
});

test("an instance can be updated, disabled and removed", () => {
  const store = makeStore();
  const added = store.add(
    {
      kind: "jellyfin",
      name: "Old name",
      baseUrl: "http://jelly.lan:8096",
      apiKey: "first-key",
    },
    "ui:local",
  );

  const renamed = store.update(
    added.id,
    { name: "New name", baseUrl: "https://jelly.lan/", enabled: false },
    "ui:local",
  );
  assert.equal(renamed.name, "New name");
  assert.equal(renamed.baseUrl, "https://jelly.lan");
  assert.equal(renamed.enabled, false);
  assert.equal(store.apiKeyFor(added.id), "first-key");

  const rotated = store.update(added.id, { apiKey: "second-key" }, "ui:local");
  assert.equal(rotated.hasApiKey, true);
  assert.equal(store.apiKeyFor(added.id), "second-key");

  assert.equal(store.remove(added.id), true);
  assert.equal(store.get(added.id), null);
  assert.equal(store.remove(added.id), false);
});

test("ids are UUIDs and a deletion never lets a new instance reuse a reference", () => {
  const store = makeStore();
  const first = store.add(
    { kind: "jellyfin", name: "A", baseUrl: "http://a.example", apiKey: "a" },
    "ui:local",
  );
  const second = store.add(
    { kind: "qbittorrent", name: "B", baseUrl: "http://b.example", apiKey: "b" },
    "ui:local",
  );

  assert.match(first.id, UUID);
  assert.match(second.id, UUID);
  assert.notEqual(first.id, second.id);

  store.remove(first.id);
  const third = store.add(
    { kind: "jellyfin", name: "C", baseUrl: "http://c.example", apiKey: "c" },
    "ui:local",
  );

  assert.match(third.id, UUID);
  assert.notEqual(third.id, first.id);
  assert.notEqual(third.id, second.id);
  assert.equal(store.get(first.id), null);
});

test("the environment fallback is synthesised, enabled and never persisted", () => {
  const store = makeStore({
    env: { JELLYFIN_URL: "http://env.jelly.lan:8096/", JELLYFIN_API_KEY: "env-secret" },
  });

  const fallback = store.list().find((instance) => instance.id === "jellyfin:env");
  assert.ok(fallback !== undefined);
  assert.equal(fallback.kind, "jellyfin");
  assert.equal(fallback.source, "env");
  assert.equal(fallback.enabled, true);
  assert.equal(fallback.baseUrl, "http://env.jelly.lan:8096");
  assert.equal(fallback.hasApiKey, true);
  assert.equal(JSON.stringify(fallback).includes("env-secret"), false);
  assert.equal(store.apiKeyFor("jellyfin:env"), "env-secret");
  assert.equal(rawRows().length, 0);

  store.add(
    { kind: "qbittorrent", name: "qBittorrent", baseUrl: "http://qb.example", apiKey: "qb-secret" },
    "ui:local",
  );
  assert.ok(store.list().some((instance) => instance.id === "jellyfin:env"));

  const rows = rawRows();
  assert.equal(rows.some((row) => row.secret_envelope.includes("env-secret")), false);
  assert.equal(rows.some((row) => row.secret_envelope.includes("qb-secret")), false);
  assert.equal(rows.length, 1);

  const stored = store.add(
    { kind: "jellyfin", name: "Stored", baseUrl: "http://stored.jelly.lan", apiKey: "stored-secret" },
    "ui:local",
  );
  assert.equal(store.list().some((instance) => instance.id === "jellyfin:env"), false);

  store.remove(stored.id);
  assert.ok(store.list().some((instance) => instance.id === "jellyfin:env"));
});

test("the environment fallback follows the environment without a restart", () => {
  const env: Record<string, string | undefined> = {};
  const store = new IntegrationConfigStore({
    env,
    clock: () => "2026-12-04T12:00:00.000Z",
  });

  assert.equal(store.list().some((instance) => instance.id === "jellyfin:env"), false);

  env.JELLYFIN_URL = "http://late.jelly.lan:8096";
  env.JELLYFIN_API_KEY = "first-env-key";
  assert.equal(store.list().some((instance) => instance.id === "jellyfin:env"), true);
  assert.equal(store.apiKeyFor("jellyfin:env"), "first-env-key");

  env.JELLYFIN_API_KEY = "rotated-env-key";
  assert.equal(store.apiKeyFor("jellyfin:env"), "rotated-env-key");
});

test("a partial environment fallback is not invented", () => {
  const urlOnly = makeStore({ env: { JELLYFIN_URL: "http://env.jelly.lan:8096" } });
  assert.equal(urlOnly.list().some((instance) => instance.id === "jellyfin:env"), false);

  const keyOnly = makeStore({ env: { JELLYFIN_API_KEY: "env-secret" } });
  assert.equal(keyOnly.list().some((instance) => instance.id === "jellyfin:env"), false);
});

test("the environment instance is read-only", () => {
  const store = makeStore({
    env: { JELLYFIN_URL: "http://env.jelly.lan:8096", JELLYFIN_API_KEY: "env-secret" },
  });

  assert.throws(
    () => store.update("jellyfin:env", { name: "Renamed" }, "ui:local"),
    (error: unknown) => IntegrationError.is(error) && error.kind === "invalid",
  );
  assert.throws(
    () => store.remove("jellyfin:env"),
    (error: unknown) => IntegrationError.is(error) && error.kind === "invalid",
  );
});

test("the view says whether this build can build the row, and a write refuses the rest", () => {
  const store = makeStore();
  const jellyfin = store.add(
    {
      kind: "jellyfin",
      name: "Living room",
      baseUrl: "http://jelly.lan:8096",
      apiKey: "jelly-secret",
    },
    "ui:local",
  );
  assert.equal(jellyfin.available, true);
  assert.equal(jellyfin.unavailableReason, null);

  assert.throws(
    () =>
      store.add(
        {
          kind: "kodi",
          name: "Kodi",
          baseUrl: "http://kodi.lan:8080",
          apiKey: "kodi-password",
        },
        "ui:local",
      ),
    /no adapter/,
  );
});

test("a legacy integrations.json document is imported with sealed secrets and removed", () => {
  const legacyDirectory = path.join(stateDir, "integrations");
  const legacyFile = path.join(legacyDirectory, "integrations.json");
  fs.mkdirSync(legacyDirectory, { recursive: true });
  const legacy = {
    version: 1,
    instances: [
      {
        id: "legacy-jellyfin-1",
        kind: "jellyfin",
        name: "Legacy Jellyfin",
        baseUrl: "http://legacy.jelly.lan:8096",
        apiKey: "legacy-jelly-secret",
        enabled: true,
        createdAt: "2026-12-14T13:30:42.567Z",
        createdBy: "ui:local",
      },
    ],
  };
  fs.writeFileSync(legacyFile, `${JSON.stringify(legacy, null, 2)}\n`, { mode: 0o600 });

  const store = new IntegrationConfigStore({ env: {} });
  const view = store.get("legacy-jellyfin-1");
  assert.equal(view?.name, "Legacy Jellyfin");
  assert.equal(view?.baseUrl, "http://legacy.jelly.lan:8096");
  assert.equal(view?.hasApiKey, true);
  assert.equal(store.apiKeyFor("legacy-jellyfin-1"), "legacy-jelly-secret");
  const rows = rawRows();
  assert.equal(rows.length, 1);
  assert.match(rows[0]?.secret_envelope ?? "", /^freebootarr:v2:/);
  assert.equal(rows[0]?.secret_envelope.includes("legacy-jelly-secret"), false);
  assert.equal(fs.existsSync(legacyFile), false, "the plaintext JSON file is removed after import");
});
