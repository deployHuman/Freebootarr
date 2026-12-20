/**
 * The four torrent adapters at the registry boundary.
 *
 * Each implementation is asserted as data (the field and secret lists a form
 * builds itself from), then as a row: created through the store, read back
 * masked, and built into a real adapter. The adapter assertions read the
 * private wiring fields through a cast rather than teaching a fake fetch
 * four more protocols — the adapters' own tests already prove the protocols,
 * and this file owns the settings→constructor mapping.
 *
 * No socket is opened: an injected fetch that throws stands where the
 * transport would be, and no assertion reaches it.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { ProviderInput } from "../src/registry/index.js";

import { at } from "./support-at.js";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-registry-clients-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.FREEBOOTARR_PROVIDER_KEY;
delete process.env.OVERTURE_PROVIDER_KEY;

type Registry = typeof import("../src/registry/index.js");
type Clients = typeof import("../src/clients/index.js");
type DownloadClient = import("../src/clients/index.js").DownloadClient;
type DbModule = typeof import("../src/db.js");
type Logs = typeof import("../src/logs/root.js");

let registry: Registry;
let clients: Clients;
let dbmod: DbModule;
let NOOP: Logs["NOOP_LOGGER"];

const LONG_SECRET = "hunter2-do-not-log-0123456789";
const SHORT_SECRET = "s3cr3t";

/** Every constructor takes an optional fetch; this one proves it is unused. */
const noFetch = async (): Promise<Response> => {
  throw new Error("this test must not open a network connection");
};

let tick = 0;
function clock(): string {
  tick += 1;
  return new Date(Date.UTC(2026, 11, 4, 22, 0, tick)).toISOString();
}

function service() {
  return new registry.ProviderService({
    clock,
    actor: "test:registry-clients",
    logger: NOOP,
    instantiate: { fetch: noFetch, logger: NOOP },
  });
}

function peek<T>(value: object, field: string): T {
  return (value as unknown as Record<string, unknown>)[field] as T;
}

function expectRefusal(run: () => unknown, ...fields: readonly string[]): void {
  assert.throws(run, (error: unknown) => {
    assert.ok(
      error instanceof registry.ProviderValidationError,
      `expected a validation refusal, got ${(error as Error)?.name}: ${(error as Error)?.message}`,
    );
    for (const field of fields) {
      assert.ok(
        error.errors.some((entry) => entry.field === field),
        `expected a refusal naming ${field}, got ${JSON.stringify(error.errors)}`,
      );
    }
    return true;
  });
}

function builtClient(svc: ReturnType<typeof service>, id: string): DownloadClient {
  const provider = svc.store.withSecrets(id);
  assert.ok(provider, `provider ${id} should exist`);
  const built = registry.instantiateProvider(provider, { fetch: noFetch, logger: NOOP });
  assert.equal(built.kind, "download-client");
  if (built.kind !== "download-client") throw new Error("unreachable");
  return built.client;
}

const TORRENT_ADAPTERS = ["transmission", "deluge", "rtorrent", "aria2"] as const;

before(async () => {
  dbmod = await import("../src/db.js");
  const migrations = await import("../src/migrations.js");
  migrations.migrate();
  registry = await import("../src/registry/index.js");
  clients = await import("../src/clients/index.js");
  const logs = await import("../src/logs/root.js");
  NOOP = logs.NOOP_LOGGER;
});

after(() => {
  dbmod?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

// -------------------------------------------------------------- descriptors

test("the four torrent adapters are listed, resolvable and declared as built-ins", () => {
  const listed = registry.listImplementations("download-client");
  assert.deepEqual(
    listed.map((entry) => entry.id),
    ["qbittorrent", "sabnzbd", ...TORRENT_ADAPTERS],
  );

  for (const id of TORRENT_ADAPTERS) {
    const descriptor = registry.implementationFor("download-client", id);
    assert.ok(descriptor, `${id} should resolve by id`);
    assert.equal(descriptor.kind, "download-client");
    assert.equal(descriptor.available, true);
    assert.equal(descriptor.adapter, id);
    assert.equal(descriptor.protocol, "torrent");
    assert.equal(descriptor.privacy, null);
    assert.equal(descriptor.catalogueId, null);
    assert.equal(descriptor.requiresDefinition, false);
    assert.deepEqual(descriptor.suggestedDomains, []);
    assert.deepEqual(descriptor.defaults, {});

    const url = descriptor.settings.find((spec) => spec.field === "baseUrl");
    assert.equal(url?.kind, "url", `${id} must declare a URL setting`);
    assert.equal(url?.required, true, `${id} must require its URL`);
    for (const spec of [...descriptor.settings, ...descriptor.secrets]) {
      assert.ok(spec.help.length > 0, `${id}.${spec.field} needs help text`);
    }
  }
});

test("each adapter's settings and secrets match its constructor", () => {
  const descriptor = (id: string) => {
    const found = registry.implementationFor("download-client", id);
    assert.ok(found);
    return found;
  };

  const transmission = descriptor("transmission");
  assert.deepEqual(
    transmission.settings.map((spec) => spec.field),
    ["baseUrl", "username", "downloadDir", "pathMappings"],
  );
  assert.deepEqual(transmission.secrets.map((spec) => spec.field), ["password"]);
  assert.equal(at(transmission.secrets, 0).required, false);
  assert.equal(at(transmission.secrets, 0).requiredWith, "username");

  const deluge = descriptor("deluge");
  assert.deepEqual(
    deluge.settings.map((spec) => spec.field),
    ["baseUrl", "category", "savePath", "pathMappings"],
  );
  assert.deepEqual(deluge.secrets.map((spec) => spec.field), ["password"]);
  // Deluge's RPC login has no username, so its password is the whole credential.
  assert.equal(at(deluge.secrets, 0).required, true);
  assert.equal(at(deluge.secrets, 0).requiredWith, undefined);

  const rtorrent = descriptor("rtorrent");
  assert.deepEqual(
    rtorrent.settings.map((spec) => spec.field),
    ["baseUrl", "username", "category", "savePath", "pathMappings"],
  );
  assert.deepEqual(rtorrent.secrets.map((spec) => spec.field), ["password"]);
  assert.equal(at(rtorrent.secrets, 0).required, false);
  assert.equal(at(rtorrent.secrets, 0).requiredWith, "username");

  const aria2 = descriptor("aria2");
  assert.deepEqual(
    aria2.settings.map((spec) => spec.field),
    ["baseUrl", "savePath", "pathMappings"],
  );
  assert.deepEqual(aria2.secrets.map((spec) => spec.field), ["secret"]);
  // `--rpc-secret` may be absent; an unauthenticated endpoint is legitimate.
  assert.equal(at(aria2.secrets, 0).required, false);
  assert.equal(at(aria2.secrets, 0).requiredWith, undefined);
});

// ---------------------------------------------------------------- instances

test("a row round-trips and builds the adapter it names", () => {
  const svc = service();

  const rows: readonly ProviderInput[] = [
    {
      id: "tr-home",
      kind: "download-client",
      implementation: "transmission",
      name: "Transmission at home",
      settings: {
        baseUrl: "https://proxy.example/transmission",
        username: "media",
        downloadDir: "/downloads/tv",
      },
      secrets: { password: LONG_SECRET },
    },
    {
      id: "deluge-home",
      kind: "download-client",
      implementation: "deluge",
      name: "Deluge at home",
      settings: {
        baseUrl: "http://127.0.0.1:8112",
        category: "freebootarr",
        savePath: "/downloads/deluge",
      },
      secrets: { password: LONG_SECRET },
    },
    {
      id: "rtorrent-home",
      kind: "download-client",
      implementation: "rtorrent",
      name: "rTorrent behind the proxy",
      settings: {
        baseUrl: "https://proxy.example/rtorrent",
        username: "media",
        category: "freebootarr",
        savePath: "/downloads/rtorrent",
      },
      secrets: { password: LONG_SECRET },
    },
    {
      id: "aria2-home",
      kind: "download-client",
      implementation: "aria2",
      name: "aria2 on the seedbox",
      settings: { baseUrl: "http://127.0.0.1:6800", savePath: "/downloads/aria2" },
    },
  ];

  for (const row of rows) {
    const created = svc.create(row);
    assert.equal(created.implementation, row.implementation);
    assert.equal(created.enabled, true);
    assert.deepEqual(created.settings, row.settings);
    assert.deepEqual(svc.get(row.id)?.settings, row.settings);
  }

  const transmission = builtClient(svc, "tr-home");
  assert.ok(transmission instanceof clients.TransmissionClient);
  assert.equal(transmission.id, "tr-home");
  assert.equal(transmission.protocol, "torrent");
  assert.equal(peek(transmission, "baseUrl"), "https://proxy.example/transmission");
  assert.equal(peek(transmission, "downloadDir"), "/downloads/tv");
  assert.match(peek(transmission, "authorization"), /^Basic /);

  const deluge = builtClient(svc, "deluge-home");
  assert.ok(deluge instanceof clients.DelugeClient);
  assert.equal(deluge.id, "deluge-home");
  assert.equal(deluge.protocol, "torrent");
  assert.equal(peek(deluge, "baseUrl"), "http://127.0.0.1:8112");
  assert.equal(peek(deluge, "category"), "freebootarr");
  assert.equal(peek(deluge, "savePath"), "/downloads/deluge");

  const rtorrent = builtClient(svc, "rtorrent-home");
  assert.ok(rtorrent instanceof clients.RtorrentClient);
  assert.equal(rtorrent.id, "rtorrent-home");
  assert.equal(rtorrent.protocol, "torrent");
  assert.equal(peek(rtorrent, "baseUrl"), "https://proxy.example/rtorrent");
  assert.equal(peek(rtorrent, "category"), "freebootarr");
  assert.equal(peek(rtorrent, "savePath"), "/downloads/rtorrent");
  assert.match(peek(rtorrent, "authorization"), /^Basic /);

  const aria2 = builtClient(svc, "aria2-home");
  assert.ok(aria2 instanceof clients.Aria2Client);
  assert.equal(aria2.id, "aria2-home");
  assert.equal(aria2.protocol, "torrent");
  assert.equal(peek(aria2, "baseUrl"), "http://127.0.0.1:6800");
  assert.equal(peek(aria2, "savePath"), "/downloads/aria2");
  assert.equal(peek(aria2, "secret"), null);
});

test("the enabled-client list picks the new adapters up generically", () => {
  const svc = service();
  svc.create({
    id: "listed-tr",
    kind: "download-client",
    implementation: "transmission",
    name: "Listed Transmission",
    settings: { baseUrl: "http://127.0.0.1:9091" },
  });
  svc.create({
    id: "listed-deluge",
    kind: "download-client",
    implementation: "deluge",
    name: "Listed Deluge",
    settings: { baseUrl: "http://127.0.0.1:8112" },
    secrets: { password: LONG_SECRET },
  });
  svc.create({
    id: "listed-rtorrent",
    kind: "download-client",
    implementation: "rtorrent",
    name: "Listed rTorrent",
    settings: { baseUrl: "http://127.0.0.1:5000" },
  });
  svc.create({
    id: "listed-aria2",
    kind: "download-client",
    implementation: "aria2",
    name: "Listed aria2",
    settings: { baseUrl: "http://127.0.0.1:6800" },
  });

  const { handles, unavailable, failed } = registry.enabledDownloadClients(svc.store, {
    fetch: noFetch,
    logger: NOOP,
  });

  assert.deepEqual(unavailable, []);
  assert.deepEqual(failed, []);
  const ids = handles.map((client) => client.id);
  for (const id of ["listed-tr", "listed-deluge", "listed-rtorrent", "listed-aria2"]) {
    assert.ok(ids.includes(id), `enabledDownloadClients should hold ${id}, got ${ids.join(", ")}`);
  }
});

// --------------------------------------------------------------- refusals

test("a missing URL or a required secret is refused by a path that names the field", () => {
  const svc = service();
  const base = { kind: "download-client" as const };

  expectRefusal(
    () =>
      svc.create({
        ...base,
        id: "tr-no-url",
        implementation: "transmission",
        name: "Transmission without a URL",
        settings: {},
      }),
    "settings.baseUrl",
  );

  expectRefusal(
    () =>
      svc.create({
        ...base,
        id: "deluge-no-password",
        implementation: "deluge",
        name: "Deluge without a password",
        settings: { baseUrl: "http://127.0.0.1:8112" },
      }),
    "secrets.password",
  );

  expectRefusal(
    () =>
      svc.create({
        ...base,
        id: "deluge-no-url",
        implementation: "deluge",
        name: "Deluge without a URL",
        settings: {},
      }),
    "settings.baseUrl",
    "secrets.password",
  );

  expectRefusal(
    () =>
      svc.create({
        ...base,
        id: "tr-half-credential",
        implementation: "transmission",
        name: "Transmission with half a credential",
        settings: { baseUrl: "http://127.0.0.1:9091", username: "media" },
      }),
    "secrets.password",
  );

  expectRefusal(
    () =>
      svc.create({
        ...base,
        id: "rtorrent-half-credential",
        implementation: "rtorrent",
        name: "rTorrent with half a proxy credential",
        settings: { baseUrl: "https://proxy.example/rtorrent", username: "media" },
      }),
    "secrets.password",
  );

  expectRefusal(
    () =>
      svc.create({
        ...base,
        id: "aria2-no-url",
        implementation: "aria2",
        name: "aria2 without a URL",
        settings: {},
      }),
    "settings.baseUrl",
  );

  // A refused create must not leave a row behind.
  assert.equal(svc.get("deluge-no-password"), null);
});

// ----------------------------------------------------------------- secrets

test("a password is masked in every read shape and present only in withSecrets", () => {
  const svc = service();
  svc.create({
    id: "deluge-secret",
    kind: "download-client",
    implementation: "deluge",
    name: "Deluge with a secret",
    settings: { baseUrl: "http://127.0.0.1:8112" },
    secrets: { password: LONG_SECRET },
  });

  const view = svc.get("deluge-secret");
  assert.ok(view);
  assert.equal(view.hasSecrets, true);
  assert.equal(view.secrets.password, `${registry.SECRET_MASK}6789`);
  assert.equal(svc.store.withSecrets("deluge-secret")?.secrets.password, LONG_SECRET);

  const listed = svc.list().filter((entry) => entry.id === "deluge-secret");
  assert.equal(listed.length, 1);
  assert.deepEqual(listed[0], view);

  // The read shapes carry neither the plaintext nor a useful part of it.
  assert.ok(!JSON.stringify(svc.list()).includes(LONG_SECRET));
  assert.ok(!JSON.stringify(view).includes(LONG_SECRET));
});

test("aria2 accepts an unauthenticated endpoint and still masks a supplied secret", () => {
  const svc = service();
  svc.create({
    id: "aria2-open",
    kind: "download-client",
    implementation: "aria2",
    name: "aria2 without a secret",
    settings: { baseUrl: "http://127.0.0.1:6800" },
  });

  const open = svc.get("aria2-open");
  assert.ok(open);
  assert.deepEqual(open.secrets, {});
  assert.equal(open.hasSecrets, false);
  assert.equal(peek(builtClient(svc, "aria2-open"), "secret"), null);

  svc.create({
    id: "aria2-locked",
    kind: "download-client",
    implementation: "aria2",
    name: "aria2 with a secret",
    settings: { baseUrl: "http://127.0.0.1:6801" },
    secrets: { secret: SHORT_SECRET },
  });

  const locked = svc.get("aria2-locked");
  assert.ok(locked);
  assert.equal(locked.secrets.secret, registry.SECRET_MASK);
  assert.equal(svc.store.withSecrets("aria2-locked")?.secrets.secret, SHORT_SECRET);
  assert.equal(peek(builtClient(svc, "aria2-locked"), "secret"), SHORT_SECRET);
});

// -------------------------------------------------------------- typed errors

test("a row whose required secret is gone fails as a typed config error", async () => {
  const at = clock();
  dbmod
    .db()
    .prepare(
      `INSERT INTO providers
         (id, kind, implementation, name, enabled, settings_json, secret_envelope,
          secret_hint_json, created_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?, 1, ?, NULL, NULL, epoch_ms(?), epoch_ms(?))`,
    )
    .run(
      "deluge-hand-edited",
      "download-client",
      "deluge",
      "Deluge with a lost ciphertext",
      JSON.stringify({ baseUrl: "http://127.0.0.1:8112" }),
      at,
      at,
    );

  const svc = service();
  const provider = svc.store.withSecrets("deluge-hand-edited");
  assert.ok(provider);

  assert.throws(
    () => registry.instantiateProvider(provider, { fetch: noFetch, logger: NOOP }),
    (error: unknown) =>
      error instanceof registry.ProviderRegistryError &&
      error.code === "invalid-config" &&
      error.details.field === "secrets.password",
  );

  // connection.ts is generic over DownloadClient, so the same row answers a
  // test-connection with the typed failure instead of an exception.
  const probe = await svc.test("deluge-hand-edited");
  assert.equal(probe.ok, false);
  if (probe.ok) throw new Error("unreachable");
  assert.equal(probe.code, "invalid-config");
  assert.match(probe.message, /secrets\.password/);
  assert.equal(probe.retryAfterMs, null);
});
