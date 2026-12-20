/**
 * The saved storage devices at the store's own boundary: the migration, the
 * slug and the GUID identity, the upsert, the archive tombstone, the mount plan
 * and the snapshot defaults. Nothing here opens a network or a second
 * connection; each test gets its own temporary database.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { applyMigrations, LATEST_VERSION, MIGRATIONS } from "../src/migrations.js";
import {
  StorageDeviceArchivedError,
  StorageDeviceNotFoundError,
  StorageStore,
} from "../src/storage/store.js";
import type { StorageDeviceInput, StorageMount } from "../src/storage/types.js";

const root = fs.mkdtempSync(path.join(process.cwd(), ".tmp-storage-store-"));
const connections: DatabaseSync[] = [];

process.on("exit", () => {
  for (const database of connections) {
    try {
      database.close();
    } catch {
      // The file is removed below regardless; a closed connection is not evidence.
    }
  }
  fs.rmSync(root, { recursive: true, force: true });
});

let files = 0;
let tick = 0;

function clock(): string {
  tick += 1;
  return new Date(Date.UTC(2026, 11, 7, 18, 0, tick)).toISOString();
}

function open(label: string): { database: DatabaseSync; store: StorageStore } {
  files += 1;
  const database = new DatabaseSync(path.join(root, `${label}-${files}.db`));
  connections.push(database);
  applyMigrations(database, MIGRATIONS, 0);
  return { database, store: new StorageStore({ database, clock }) };
}

function input(overrides: Partial<StorageDeviceInput> = {}): StorageDeviceInput {
  return {
    host: "192.168.77.71",
    addresses: ["192.168.77.71"],
    protocols: ["smb", "nfs"],
    shares: [],
    evidence: [{ seen: 'TLS certificate subject "O=iXsystems"', strength: "confirm" }],
    confidence: "confirmed",
    ...overrides,
  };
}

function count(database: DatabaseSync): number {
  const row = database.prepare("SELECT COUNT(*) AS n FROM storage_devices").get() as { n: number };
  return row.n;
}

const MOUNT: StorageMount = {
  environment: "linux",
  style: "host-mount",
  hostPath: "/mnt/nas/Filmer",
  containerPath: "/media/movie",
  auth: "guest",
  plannedAt: "2026-12-07T18:30:00.000Z",
};

test("the migration applies to a fresh database and creates the table and its indexes", () => {
  const { database } = open("schema");

  const version = database.prepare("PRAGMA user_version").get() as { user_version: number };
  assert.equal(version.user_version, LATEST_VERSION);

  const table = database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'storage_devices'")
    .get();
  assert.ok(table, "storage_devices must exist after the migration");

  const indexes = database
    .prepare(
      `SELECT name FROM sqlite_master
        WHERE type = 'index' AND tbl_name = 'storage_devices' AND name NOT LIKE 'sqlite_%'
        ORDER BY name`,
    )
    .all() as { name: string }[];
  assert.deepEqual(
    indexes.map((row) => row.name),
    ["idx_storage_devices_guid", "idx_storage_devices_host"],
  );
});

test("a saved device lists with its labels and share snapshot", () => {
  const { store } = open("save");

  const saved = store.save(
    input({
      name: "TRUENAS",
      vendor: "iXsystems",
      product: "TrueNAS SCALE",
      shares: [{ protocol: "smb", name: "Filmer", comment: "Films", access: "anonymous" }],
    }),
  );

  assert.equal(saved.id, "ixsystems-truenas");
  assert.equal(saved.discoveredAt, saved.lastSeenAt);
  assert.deepEqual(store.list().map((device) => device.id), [saved.id]);

  const read = store.get(saved.id);
  assert.ok(read);
  assert.equal(read.name, "TRUENAS");
  assert.equal(read.vendor, "iXsystems");
  assert.equal(read.product, "TrueNAS SCALE");
  assert.equal(read.host, "192.168.77.71");
  assert.deepEqual(read.addresses, ["192.168.77.71"]);
  assert.deepEqual(read.protocols, ["smb", "nfs"]);
  assert.deepEqual(read.shares, [
    { protocol: "smb", name: "Filmer", comment: "Films", access: "anonymous" },
  ]);
  assert.deepEqual(read.evidence, [
    { seen: 'TLS certificate subject "O=iXsystems"', strength: "confirm" },
  ]);
  assert.equal(read.confidence, "confirmed");
  assert.equal(read.archivedAt, undefined);
});

test("the slug is <vendor>-<name> lowercased, with a numeric suffix on collision", () => {
  const { store } = open("slugs");

  const first = store.save(input({ vendor: "Synology", name: "DiskStation" }));
  assert.equal(first.id, "synology-diskstation");

  const second = store.save(input({ vendor: "Synology", name: "DiskStation", host: "192.168.77.126" }));
  assert.equal(second.id, "synology-diskstation-2");

  const third = store.save(input({ vendor: "Synology", name: "DiskStation", host: "192.168.77.127" }));
  assert.equal(third.id, "synology-diskstation-3");

  // Non-alphanumerics collapse to one hyphen and the ends are trimmed.
  const named = store.save(input({ name: "  TrueNAS  Server! ", host: "10.0.0.5" }));
  assert.equal(named.id, "truenas-server");

  // With neither a vendor nor a name, the address is the only stable base.
  const addressed = store.save(input({ host: "10.0.0.9" }));
  assert.equal(addressed.id, "10-0-0-9");
});

test("saving an existing id updates that row instead of inserting another", () => {
  const { store, database } = open("upsert");

  const first = store.save(
    input({ id: "truenas", name: "TRUENAS", shares: [{ protocol: "nfs", name: "/mnt/storage/Dump", access: "anonymous" }] }),
  );
  const second = store.save(
    input({
      id: "truenas",
      name: "TRUENAS",
      host: "192.168.77.72",
      shares: [{ protocol: "nfs", name: "/mnt/storage/Filmer", access: "anonymous" }],
    }),
  );

  assert.equal(second.id, "truenas");
  assert.equal(second.host, "192.168.77.72");
  assert.deepEqual(second.shares, [
    { protocol: "nfs", name: "/mnt/storage/Filmer", access: "anonymous" },
  ]);
  assert.equal(second.discoveredAt, first.discoveredAt, "the first discovery instant is kept");
  assert.notEqual(second.lastSeenAt, first.lastSeenAt, "a save refreshes the last-seen instant");
  assert.equal(count(database), 1);
});

test("a GUID at a new address updates the same row", () => {
  const { store, database } = open("guid");

  const first = store.save(input({ vendor: "iXsystems", name: "TRUENAS", serverGuid: "GUID-1" }));
  const second = store.save(
    input({
      vendor: "iXsystems",
      name: "TRUENAS",
      serverGuid: "GUID-1",
      host: "192.168.77.99",
      shares: [{ protocol: "smb", name: "Filmer", access: "anonymous" }],
    }),
  );

  assert.equal(second.id, first.id);
  assert.equal(second.host, "192.168.77.99");
  assert.deepEqual(second.shares, [{ protocol: "smb", name: "Filmer", access: "anonymous" }]);
  assert.equal(count(database), 1);

  // The GUID is the identity; an explicit id that names a different row loses.
  const third = store.save(input({ id: "some-other-id", serverGuid: "GUID-1", host: "192.168.77.100" }));
  assert.equal(third.id, first.id);
  assert.equal(count(database), 1);
});

test("archive keeps the row and hides it from the default list", () => {
  const { store, database } = open("archive");

  store.save(input({ vendor: "iXsystems", name: "TRUENAS", serverGuid: "GUID-1" }));
  const saved = store.save(input({ vendor: "Synology", name: "DiskStation", host: "192.168.77.126" }));

  const archived = store.archive(saved.id);
  assert.equal(archived.id, saved.id);
  assert.ok(archived.archivedAt);
  assert.deepEqual(store.list().map((device) => device.id), ["ixsystems-truenas"]);
  assert.deepEqual(
    store.list({ includeArchived: true }).map((device) => device.id),
    ["ixsystems-truenas", "synology-diskstation"],
    "archived rows come last",
  );
  assert.ok(store.get(saved.id)?.archivedAt, "an archived row is still resolvable");
  assert.equal(count(database), 2, "archive is a tombstone, not a delete");

  // Idempotent: a retried forget keeps the first timestamp.
  assert.equal(store.archive(saved.id).archivedAt, archived.archivedAt);
});

test("a scan's record revives the forgotten row instead of minting a second one", () => {
  const { store, database } = open("revive");

  const first = store.save(input({ vendor: "iXsystems", name: "TRUENAS", serverGuid: "GUID-1" }));
  store.archive(first.id);
  assert.deepEqual(store.list().map((device) => device.id), []);

  // The scan is the caller: the promise on the Storage page is that forgetting
  // only hides the row until the next scan lists it again.
  const revived = store.record(
    input({ vendor: "iXsystems", name: "TRUENAS", serverGuid: "GUID-1", host: "192.168.77.99" }),
  );

  assert.equal(revived.id, first.id, "one device is one row");
  assert.equal(revived.archivedAt, undefined);
  assert.equal(revived.host, "192.168.77.99");
  assert.equal(count(database), 1, "no `-2` row for the same hardware");
  assert.deepEqual(store.list().map((device) => device.id), [first.id]);

  // A manual save is unchanged: an explicit id that names an archived row is
  // refused, and an id-free save treats the forgotten GUID as unknown.
  store.archive(first.id);
  assert.throws(
    () => store.save(input({ id: first.id, serverGuid: "GUID-1", host: "192.168.77.99" })),
    (error: unknown) => (error as { code?: string }).code === "archived",
  );
  const manual = store.save(input({ serverGuid: "GUID-1", host: "192.168.77.99" }));
  assert.notEqual(manual.id, first.id, "the manual path still records a fresh row");
});

test("two rows for one GUID after an old forget keep the live one", () => {
  const { store, database } = open("dup-guid");

  // The state an older save could leave: a forgotten row and a live one that
  // share the GUID, because the unique index covers live rows only.
  const first = store.save(input({ vendor: "iXsystems", name: "TRUENAS", serverGuid: "GUID-1" }));
  store.archive(first.id);
  const second = store.save(input({ vendor: "iXsystems", name: "TRUENAS", serverGuid: "GUID-1" }));
  assert.notEqual(second.id, first.id);
  assert.equal(count(database), 2);

  // A scan must not try to revive the archived twin: the live row is the device
  // the list shows, and reviving the other would break the unique index.
  const recorded = store.record(
    input({ vendor: "iXsystems", name: "TRUENAS", serverGuid: "GUID-1", host: "192.168.77.120" }),
  );
  assert.equal(recorded.id, second.id);
  assert.equal(recorded.host, "192.168.77.120");
  assert.equal(count(database), 2);
  assert.deepEqual(store.list().map((device) => device.id), [second.id]);
});

test("a missing or archived row is refused where a row is required", () => {
  const { store } = open("missing");

  assert.equal(store.get("nope"), null);
  assert.equal(store.touch("nope", { seenAt: clock() }), null);
  assert.throws(
    () => store.archive("nope"),
    (error: unknown) =>
      error instanceof StorageDeviceNotFoundError && error.code === "not-found",
  );

  const saved = store.save(input({ id: "forgotten" }));
  store.archive(saved.id);

  assert.equal(store.touch(saved.id, { seenAt: clock() }), null, "a refresh cannot resurrect it");
  assert.throws(
    () => store.save(input({ id: "forgotten" })),
    (error: unknown) =>
      error instanceof StorageDeviceArchivedError && error.code === "archived",
  );
});

test("the empty JSON column defaults round-trip as empty snapshots", () => {
  const { store, database } = open("defaults");
  const at = clock();

  database
    .prepare(
      `INSERT INTO storage_devices (id, host, confidence, discovered_at_ms, last_seen_at_ms)
       VALUES (?, ?, ?, epoch_ms(?), epoch_ms(?))`,
    )
    .run("raw", "10.0.0.9", "possible", at, at);

  const raw = store.get("raw");
  assert.ok(raw);
  assert.deepEqual(raw.addresses, []);
  assert.deepEqual(raw.protocols, []);
  assert.deepEqual(raw.shares, []);
  assert.deepEqual(raw.evidence, []);
  assert.equal("mount" in raw, false);

  const saved = store.save(
    input({ id: "empty", addresses: [], protocols: [], shares: [], evidence: [] }),
  );
  assert.deepEqual(saved.addresses, []);
  assert.deepEqual(saved.protocols, []);
  assert.deepEqual(saved.shares, []);
  assert.deepEqual(saved.evidence, []);
});

test("the mount plan round-trips and is absent when it was never set", () => {
  const { store, database } = open("mount");

  const mounted = store.save(input({ vendor: "iXsystems", name: "TRUENAS", mount: MOUNT }));
  assert.deepEqual(store.get(mounted.id)?.mount, MOUNT);

  const plain = store.save(input({ vendor: "Synology", name: "DiskStation", host: "192.168.77.126" }));
  assert.equal(plain.mount, undefined);
  const column = database
    .prepare("SELECT mount_json FROM storage_devices WHERE id = ?")
    .get(plain.id) as { mount_json: string | null };
  assert.equal(column.mount_json, null);

  // A later save from a scan omits the mount; deployment state is kept.
  const resaved = store.save(input({ id: mounted.id, vendor: "iXsystems", name: "TRUENAS" }));
  assert.deepEqual(resaved.mount, MOUNT);
  assert.equal(resaved.host, "192.168.77.71");
});

test("the schema refuses a non-array snapshot, a bad confidence and a non-object mount", () => {
  const { store, database } = open("checks");
  const saved = store.save(input({ id: "truenas" }));

  for (const value of ['{"a":1}', "not json"]) {
    assert.throws(
      () => database.prepare("UPDATE storage_devices SET shares_json = ? WHERE id = ?").run(value, saved.id),
      /CHECK constraint failed/,
      `shares_json = ${value} must be refused`,
    );
  }

  assert.throws(
    () => database.prepare("UPDATE storage_devices SET confidence = 'maybe' WHERE id = ?").run(saved.id),
    /CHECK constraint failed/,
  );
  assert.throws(
    () => database.prepare("UPDATE storage_devices SET mount_json = '[]' WHERE id = ?").run(saved.id),
    /CHECK constraint failed/,
  );
});

test("touch refreshes the snapshot without touching labels, mount or discovery time", () => {
  const { store } = open("touch");

  const saved = store.save(
    input({
      vendor: "iXsystems",
      name: "TRUENAS",
      mount: MOUNT,
      shares: [{ protocol: "nfs", name: "/mnt/storage/Dump", access: "anonymous" }],
    }),
  );
  const touched = store.touch(saved.id, {
    host: "192.168.77.99",
    shares: [{ protocol: "smb", name: "Filmer", access: "restricted" }],
    protocols: ["smb"],
    confidence: "possible",
    seenAt: clock(),
  });

  assert.ok(touched);
  assert.equal(touched.id, saved.id);
  assert.equal(touched.host, "192.168.77.99");
  assert.deepEqual(touched.shares, [{ protocol: "smb", name: "Filmer", access: "restricted" }]);
  assert.deepEqual(touched.protocols, ["smb"]);
  assert.equal(touched.confidence, "possible");
  assert.equal(touched.name, "TRUENAS");
  assert.equal(touched.discoveredAt, saved.discoveredAt);
  assert.notEqual(touched.lastSeenAt, saved.lastSeenAt);
  assert.deepEqual(touched.mount, MOUNT);
});

test("the mount's share name round-trips, and a mount that never had one stays without it", () => {
  const { store, database } = open("mount-share");

  const named: StorageMount = { ...MOUNT, share: "Filmer" };
  const saved = store.save(input({ vendor: "iXsystems", name: "TRUENAS", mount: named }));
  const read = store.get(saved.id);
  assert.ok(read);
  assert.equal(read.mount?.share, "Filmer", "the share survives a read from mount_json");

  const column = database
    .prepare("SELECT mount_json FROM storage_devices WHERE id = ?")
    .get(saved.id) as { mount_json: string };
  assert.equal(
    (JSON.parse(column.mount_json) as { share?: string }).share,
    "Filmer",
    "the share is stored in mount_json rather than in a column of its own",
  );

  // A re-save replaces the whole plan, so a plan for another share renames it.
  const renamed = store.save(
    input({ id: saved.id, vendor: "iXsystems", name: "TRUENAS", mount: { ...MOUNT, share: "Serier" } }),
  );
  assert.equal(renamed.mount?.share, "Serier");

  // The field is optional: an older row and a plan saved without it are equal
  // to the fixture, never `share: undefined` — which is not the same thing.
  const plain = store.save(
    input({ id: "plain", vendor: "Synology", name: "DiskStation", host: "192.168.77.126", mount: MOUNT }),
  );
  assert.deepEqual(store.get(plain.id)?.mount, MOUNT);
});
