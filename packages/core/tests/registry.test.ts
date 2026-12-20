/**
 * The provider registry at its own boundary: validation, encryption at rest,
 * masking, enablement, archival and instantiation. Nothing here touches a
 * network or waits on real time.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { ProviderStoreOptions } from "../src/registry/index.js";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-registry-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.FREEBOOTARR_PROVIDER_KEY;
delete process.env.OVERTURE_PROVIDER_KEY;

type Core = typeof import("../src/index.js");
type Registry = typeof import("../src/registry/index.js");
type DbModule = typeof import("../src/db.js");
type Logs = typeof import("../src/logs/root.js");

let core: Core;
let registry: Registry;
let dbmod: DbModule;
let NOOP: Logs["NOOP_LOGGER"];

const KEY_FILE = path.join(stateDir, "provider-secrets.key");
const LONG_SECRET = "hunter2-do-not-log-0123456789";
const SHORT_SECRET = "s3cr3t";

let tick = 0;
function clock(): string {
  tick += 1;
  return new Date(Date.UTC(2026, 11, 4, 20, 0, tick)).toISOString();
}

function store(options: Partial<ProviderStoreOptions> = {}) {
  return new registry.ProviderStore({
    clock,
    actor: "test:registry",
    logger: NOOP,
    ...options,
  });
}

const shared = (): ReturnType<typeof store> => store();

before(async () => {
  dbmod = await import("../src/db.js");
  const migrations = await import("../src/migrations.js");
  migrations.migrate();
  core = await import("../src/index.js");
  registry = await import("../src/registry/index.js");
  const logs = await import("../src/logs/root.js");
  NOOP = logs.NOOP_LOGGER;
});

after(() => {
  dbmod?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function expectRefusal(run: () => unknown, field: string): void {
  assert.throws(run, (error: unknown) => {
    assert.ok(
      error instanceof registry.ProviderValidationError,
      `expected a validation refusal, got ${(error as Error)?.name}: ${(error as Error)?.message}`,
    );
    assert.ok(
      error.errors.some((entry) => entry.field === field),
      `expected a refusal naming ${field}, got ${JSON.stringify(error.errors)}`,
    );
    return true;
  });
}

function createQbt(id = "qbt-home") {
  return shared().create({
    id,
    kind: "download-client",
    implementation: "qbittorrent",
    name: "qBittorrent at home",
    settings: { baseUrl: "http://127.0.0.1:8080", username: "admin", category: "freebootarr" },
    secrets: { password: LONG_SECRET },
  });
}

// ------------------------------------------------------------------- create

test("a provider is created, listed and read back without its secret", () => {
  const instance = createQbt();

  assert.equal(instance.id, "qbt-home");
  assert.equal(instance.kind, "download-client");
  assert.equal(instance.implementation, "qbittorrent");
  assert.equal(instance.enabled, true);
  assert.equal(instance.archived, false);
  assert.equal(instance.available, true);
  assert.equal(instance.unavailableReason, null);
  assert.deepEqual(instance.settings, {
    baseUrl: "http://127.0.0.1:8080",
    username: "admin",
    category: "freebootarr",
  });

  const read = shared().get("qbt-home");
  assert.deepEqual(read, instance);

  const listed = shared().list();
  assert.deepEqual(listed.map((entry) => entry.id), ["qbt-home"]);
});

test("a duplicate id is refused and does not overwrite the first row", () => {
  createQbt("qbt-duplicate");

  assert.throws(
    () =>
      shared().create({
        id: "qbt-duplicate",
        kind: "download-client",
        implementation: "qbittorrent",
        name: "Impostor",
        settings: { baseUrl: "http://127.0.0.1:9999" },
      }),
    (error: unknown) => error instanceof registry.ProviderDuplicateError && error.code === "duplicate",
  );

  assert.equal(shared().get("qbt-duplicate")?.name, "qBittorrent at home");
});

test("validation refuses and names the field", () => {
  const base = {
    id: "qbt-invalid",
    kind: "download-client" as const,
    implementation: "qbittorrent",
    name: "Invalid",
  };

  expectRefusal(
    () => shared().create({ ...base, settings: {} }),
    "settings.baseUrl",
  );
  expectRefusal(
    () => shared().create({ ...base, settings: { baseUrl: "ftp://host" } }),
    "settings.baseUrl",
  );
  expectRefusal(
    () => shared().create({ ...base, settings: { baseUrl: "not-a-url" } }),
    "settings.baseUrl",
  );
  expectRefusal(
    () => shared().create({ ...base, settings: { baseUrl: "http://user:pass@host" } }),
    "settings.baseUrl",
  );
  expectRefusal(
    () =>
      shared().create({
        ...base,
        settings: { baseUrl: "http://host:8080/api?apikey=leaked" },
      }),
    "settings.baseUrl",
  );
  expectRefusal(
    () => shared().create({ ...base, settings: { baseUrl: "http://host", port: 70_000 } }),
    "settings.port",
  );
  expectRefusal(
    () =>
      shared().create({
        ...base,
        settings: { baseUrl: "http://host:8080", port: 9090 },
      }),
    "settings.port",
  );
  expectRefusal(
    () =>
      shared().create({
        ...base,
        settings: { baseUrl: "http://host", password: "not-a-setting" },
      }),
    "settings.password",
  );
  expectRefusal(
    () =>
      shared().create({
        ...base,
        settings: { baseUrl: "http://host" },
        secrets: { token: "unknown-secret" },
      }),
    "secrets.token",
  );
  expectRefusal(
    () =>
      shared().create({
        ...base,
        settings: { baseUrl: "http://host", username: "admin" },
      }),
    "secrets.password",
  );
  expectRefusal(
    () => shared().create({ ...base, id: "Not A Slug", settings: { baseUrl: "http://host" } }),
    "id",
  );
  expectRefusal(
    () => shared().create({ ...base, id: "implementations", settings: { baseUrl: "http://host" } }),
    "id",
  );
  expectRefusal(
    () =>
      shared().create({
        id: "idx-unknown",
        kind: "site",
        implementation: "sabnzbd",
        name: "Wrong kind",
        settings: { baseUrl: "http://host" },
      }),
    "implementation",
  );
  expectRefusal(
    () =>
      shared().create({
        id: "idx-protocol",
        kind: "site",
        implementation: "newznab",
        name: "Newznab",
        settings: { baseUrl: "https://nzb.example/api", protocol: "torrent" },
      }),
    "settings.protocol",
  );
  expectRefusal(
    () =>
      shared().create({
        id: "idx-hosts",
        kind: "site",
        implementation: "torznab",
        name: "Torznab",
        settings: { baseUrl: "https://idx.example/api", downloadHosts: ["https://cdn.example"] },
      }),
    "settings.downloadHosts[0]",
  );

  // Nothing above may have created a row.
  assert.equal(shared().get("qbt-invalid"), null);
  assert.equal(shared().get("idx-unknown"), null);
  assert.equal(shared().get("idx-protocol"), null);
  assert.equal(shared().get("idx-hosts"), null);
});

test("a shipped site is added without naming the definition it is", () => {
  const created = shared().create({
    id: "idx-tl",
    kind: "site",
    implementation: "torrentleech",
    name: "TorrentLeech",
    secrets: { username: "someone", password: LONG_SECRET },
  });

  assert.deepEqual(created.settings, { definitionId: "torrentleech" });
  assert.equal(created.available, true);
  assert.equal(shared().get("idx-tl")?.settings.definitionId, "torrentleech");
});

// ------------------------------------------------------------------ secrets

test("a secret is encrypted at rest and never returned by a read path", () => {
  createQbt("qbt-secret");

  const row = dbmod
    .db()
    .prepare("SELECT secret_envelope, secret_hint_json FROM providers WHERE id = ?")
    .get("qbt-secret") as { secret_envelope: string; secret_hint_json: string };

  assert.match(row.secret_envelope, /^freebootarr:v2:[0-9a-f]{16}:/);
  assert.equal(row.secret_envelope.includes(LONG_SECRET), false);
  assert.equal(row.secret_envelope.includes("hunter2"), false);

  const everything = JSON.stringify(
    dbmod.db().prepare("SELECT * FROM providers").all(),
  );
  assert.equal(everything.includes(LONG_SECRET), false);

  const view = shared().get("qbt-secret");
  assert.ok(view !== null);
  const serialised = JSON.stringify(view);
  assert.equal(serialised.includes(LONG_SECRET), false);
  assert.equal(view.hasSecrets, true);
  assert.equal(view.secrets.password, `${registry.SECRET_MASK}6789`);

  const opened = shared().withSecrets("qbt-secret");
  assert.equal(opened?.secrets.password, LONG_SECRET);
});

test("a short secret is masked without revealing length or last characters", () => {
  const instance = shared().create({
    id: "idx-short",
    kind: "site",
    implementation: "torznab",
    name: "Short key",
    settings: { baseUrl: "https://idx.example/api" },
    secrets: { apiKey: SHORT_SECRET },
  });

  assert.equal(instance.secrets.apiKey, registry.SECRET_MASK);
  assert.equal(JSON.stringify(instance).includes(SHORT_SECRET), false);
  assert.equal(JSON.stringify(instance).includes("cr3t"), false);
  assert.equal(registry.maskSecret("abc"), registry.SECRET_MASK);
  assert.equal(registry.maskSecret("0123456789abcdef-xyz").endsWith("xyz"), true);

  const hint = dbmod
    .db()
    .prepare("SELECT secret_hint_json FROM providers WHERE id = ?")
    .get("idx-short") as { secret_hint_json: string };
  assert.equal(hint.secret_hint_json.includes(SHORT_SECRET), false);
});

test("the key file is created 0600 and a second store decrypts with it", () => {
  createQbt("qbt-key");

  const mode = fs.statSync(KEY_FILE).mode & 0o777;
  assert.equal(mode, 0o600);

  const reader = store();
  assert.equal(reader.withSecrets("qbt-key")?.secrets.password, LONG_SECRET);
});

test("a changed key fails loudly instead of returning an empty secret", () => {
  createQbt("qbt-rekey");

  const other = store({ key: Buffer.alloc(32, 7) });
  assert.throws(
    () => other.withSecrets("qbt-rekey"),
    (error: unknown) =>
      error instanceof registry.ProviderSecretError && error.code === "secret-unreadable",
  );
  // The read path is unaffected: a list does not decrypt.
  assert.equal(other.get("qbt-rekey")?.name, "qBittorrent at home");
});

// ------------------------------------------------------------------ updates

test("an update keeps an omitted secret, replaces settings wholesale and can clear a secret", () => {
  const instance = shared().create({
    id: "idx-update",
    kind: "site",
    implementation: "torznab",
    name: "Update me",
    settings: { baseUrl: "https://idx.example/api", downloadHosts: ["cdn.example"] },
    secrets: { apiKey: "first-key-0123456789" },
  });
  assert.deepEqual(instance.settings.downloadHosts, ["cdn.example"]);

  const renamed = shared().update("idx-update", { name: "Renamed" });
  assert.equal(renamed.name, "Renamed");
  assert.equal(shared().withSecrets("idx-update")?.secrets.apiKey, "first-key-0123456789");
  assert.deepEqual(renamed.settings, instance.settings);

  const replaced = shared().update("idx-update", {
    settings: { baseUrl: "https://other.example/api" },
  });
  // Replacing settings loses the dropped field, but the descriptor's default
  // lands where the field is silent. `protocol` is not there because the adapter
  // owns what dialect it speaks; `privacy` is a fact the row may hold.
  assert.deepEqual(replaced.settings, {
    baseUrl: "https://other.example/api",
    privacy: "public",
  });

  shared().update("idx-update", { secrets: { apiKey: "second-key-0123456789" } });
  assert.equal(shared().withSecrets("idx-update")?.secrets.apiKey, "second-key-0123456789");

  shared().update("idx-update", { secrets: { apiKey: null } });
  assert.deepEqual(shared().withSecrets("idx-update")?.secrets, {});
  assert.equal(shared().get("idx-update")?.hasSecrets, false);

  expectRefusal(
    () => shared().update("idx-update", { implementation: "newznab" } as never),
    "implementation",
  );
  expectRefusal(() => shared().update("idx-update", { name: "" }), "name");
});

// -------------------------------------------------------------- enablement

test("enable and disable are explicit, recorded, and refused for an unavailable implementation", () => {
  createQbt("qbt-toggle");

  const disabled = shared().setEnabled("qbt-toggle", false);
  assert.equal(disabled.enabled, false);
  assert.equal(shared().get("qbt-toggle")?.enabled, false);

  const enabled = shared().setEnabled("qbt-toggle", true);
  assert.equal(enabled.enabled, true);

  const events = core.listEvents({ type: "provider.disabled" });
  assert.ok(events.some((event) => event.subjectId === "qbt-toggle"));

  const unavailable = shared().create({
    id: "idx-1337x",
    kind: "site",
    implementation: "1337x",
    name: "1337x",
    settings: { baseUrl: "https://1337x.example/api" },
  });
  assert.equal(unavailable.available, false);
  assert.equal(unavailable.unavailableReason, "definition-required");
  assert.equal(unavailable.enabled, false);

  assert.throws(
    () => shared().setEnabled("idx-1337x", true),
    (error: unknown) =>
      error instanceof registry.ProviderUnavailableError &&
      error.code === "unavailable-implementation" &&
      error.reason === "definition-required",
  );
  assert.throws(
    () =>
      shared().create({
        id: "idx-1337x-on",
        kind: "site",
        implementation: "1337x",
        name: "1337x but enabled",
        enabled: true,
        settings: { baseUrl: "https://1337x.example/api" },
      }),
    (error: unknown) => error instanceof registry.ProviderValidationError,
  );
  assert.equal(shared().get("idx-1337x-on"), null);
});

// ----------------------------------------------------------- instantiation

test("both kinds instantiate from a row", () => {
  createQbt("qbt-build");
  shared().create({
    id: "idx-build",
    kind: "site",
    implementation: "torznab",
    name: "Buildable",
    settings: { baseUrl: "https://idx.example/api", privacy: "semi-private" },
    secrets: { apiKey: "build-key-0123456789" },
  });

  const qbt = shared().withSecrets("qbt-build");
  assert.ok(qbt !== null, "the download client is stored with secrets");
  const client = registry.instantiateProvider(qbt);
  assert.equal(client.kind, "download-client");
  if (client.kind === "download-client") {
    assert.equal(client.client.id, "qbt-build");
    assert.equal(client.client.protocol, "torrent");
  }

  const idx = shared().withSecrets("idx-build");
  assert.ok(idx !== null, "the indexer is stored with secrets");
  const indexer = registry.instantiateProvider(idx);
  assert.equal(indexer.kind, "indexer", "the built object is an indexer, whatever the row is called");
  if (indexer.kind === "indexer") {
    assert.equal(indexer.indexer.id, "idx-build");
    assert.equal(indexer.indexer.protocol, "torrent");
    assert.equal(indexer.indexer.privacy, "semi-private");
  }
});

test("the usenet client instantiates from its row and demands its key", () => {
  shared().create({
    id: "sab-build",
    kind: "download-client",
    implementation: "sabnzbd",
    name: "SABnzbd",
    settings: { baseUrl: "http://sab.example:8080" },
    secrets: { apiKey: "sab-key-0123456789" },
  });

  const sab = shared().withSecrets("sab-build");
  assert.ok(sab !== null, "the usenet client is stored with secrets");
  const built = registry.instantiateProvider(sab);
  assert.equal(built.kind, "download-client");
  if (built.kind === "download-client") {
    assert.equal(built.client.id, "sab-build");
    assert.equal(built.client.protocol, "usenet");
  }

  expectRefusal(
    () =>
      shared().create({
        id: "sab-no-key",
        kind: "download-client",
        implementation: "sabnzbd",
        name: "SABnzbd without a key",
        settings: { baseUrl: "http://sab.example:8080" },
      }),
    "secrets.apiKey",
  );
});

test("an unavailable implementation is a typed error, not undefined", () => {
  shared().create({
    id: "idx-1337x-build",
    kind: "site",
    implementation: "1337x",
    name: "1337x (no definition)",
    settings: { baseUrl: "https://1337x.example/api" },
  });

  const unavailable = shared().withSecrets("idx-1337x-build");
  assert.ok(unavailable !== null, "the provider is stored with secrets");

  assert.throws(
    () => registry.instantiateProvider(unavailable),
    (error: unknown) =>
      error instanceof registry.ProviderUnavailableError &&
      error.code === "unavailable-implementation" &&
      error.reason === "definition-required" &&
      error.implementationId === "1337x",
  );
});

test("a row from a newer build is readable and fails instantiation by name", () => {
  const at = clock();
  dbmod
    .db()
    .prepare(
      `INSERT INTO providers
         (id, kind, implementation, name, enabled, settings_json, secret_envelope,
          secret_hint_json, created_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?, 0, ?, NULL, NULL, epoch_ms(?), epoch_ms(?))`,
    )
    .run(
      "nzbget-from-future",
      "download-client",
      "nzbget",
      "NZBGet",
      JSON.stringify({ baseUrl: "http://nzbget.example:6789" }),
      at,
      at,
    );

  const view = shared().get("nzbget-from-future");
  assert.equal(view?.available, false);
  assert.equal(view?.unavailableReason, "unknown-implementation");

  const future = shared().withSecrets("nzbget-from-future");
  assert.ok(future !== null, "the provider is stored with secrets");

  assert.throws(
    () => registry.instantiateProvider(future),
    (error: unknown) =>
      error instanceof registry.ProviderUnavailableError &&
      error.reason === "unknown-implementation" &&
      error.implementationId === "nzbget",
  );
});

test("the implementation list tells the truth about availability", () => {
  const all = registry.listImplementations("site");
  const torznab = all.find((entry) => entry.id === "torznab");
  const definition = all.find((entry) => entry.id === "1337x");

  assert.equal(torznab?.available, true);
  assert.equal(torznab?.requiresDefinition, false);
  assert.equal(definition?.available, false);
  assert.equal(definition?.requiresDefinition, true);
  assert.equal(definition?.unavailableReason, "definition-required");
  assert.ok(all.length > 200, "the catalogue-backed list should carry the whole catalogue");
  const knaben = all.filter((entry) => entry.id === "knaben");
  assert.equal(knaben.length, 1, "the built-in adapter replaces the catalogue placeholder, not duplicates it");
  assert.equal(knaben[0]?.adapter, "knaben");
  assert.equal(knaben[0]?.available, true);
  assert.equal(knaben[0]?.requiresDefinition, false);
  assert.equal(new Set(all.map((entry) => entry.id)).size, all.length);

  const clients = registry.listImplementations("download-client");
  assert.deepEqual(
    clients.map((entry) => entry.id),
    ["qbittorrent", "sabnzbd", "transmission", "deluge", "rtorrent", "aria2"],
  );
});

// ------------------------------------------------------------------ delete

test("a delete is a tombstone: references stay resolvable and the id is never reused", () => {
  const instance = createQbt("qbt-archive");

  const decision = core.recordDecision({
    mediaType: "movie",
    subjectKind: "provider",
    subjectId: instance.id,
    subjectName: instance.name,
    action: "grab",
    outcome: "published",
  });

  const archived = shared().archive(instance.id);
  assert.equal(archived.archived, true);
  assert.equal(archived.enabled, false);
  assert.equal(archived.hasSecrets, false);
  assert.deepEqual(archived.secrets, {});
  assert.ok(archived.archivedAt !== null);

  // The secret is gone, not merely masked.
  assert.deepEqual(shared().withSecrets(instance.id)?.secrets, {});

  // History still resolves the id.
  assert.equal(core.getDecision(decision.id)?.subjectId, instance.id);
  assert.equal(shared().get(instance.id)?.name, instance.name);

  // Lists hide it unless asked, and the event stream records who went away.
  assert.ok(shared().list().every((entry) => entry.id !== instance.id));
  assert.ok(shared().list({ includeArchived: true }).some((entry) => entry.id === instance.id));
  const events = core.listEvents({ type: "provider.archived" });
  assert.ok(events.some((event) => event.subjectId === instance.id));

  // Idempotent, and the id stays burned.
  const again = shared().archive(instance.id);
  assert.equal(again.archivedAt, archived.archivedAt);

  assert.throws(
    () => createQbt(instance.id),
    (error: unknown) => error instanceof registry.ProviderDuplicateError,
  );
  assert.throws(
    () => shared().update(instance.id, { name: "Back" }),
    (error: unknown) => error instanceof registry.ProviderArchivedError,
  );
  assert.throws(
    () => shared().setEnabled(instance.id, true),
    (error: unknown) => error instanceof registry.ProviderArchivedError,
  );
});

test("list filters by kind and refuses an unknown one", () => {
  const clients = shared().list({ kind: "download-client" });
  assert.ok(clients.every((entry) => entry.kind === "download-client"));
  const indexers = shared().list({ kind: "site" });
  assert.ok(indexers.length > 0);
  assert.ok(indexers.every((entry) => entry.kind === "site"));

  assert.throws(
    () => shared().list({ kind: "tracker" as never }),
    (error: unknown) => error instanceof registry.ProviderValidationError,
  );
});
