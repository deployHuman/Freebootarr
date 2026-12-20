/**
 * The SQL grab store, its attempt log, and the baseline schema that creates both.
 *
 * Imported by path: `packages/core/src/index.ts` is another workstream's file
 * and does not export `src/persist/` yet. The modules resolve to the same
 * singletons the rest of the record uses.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const bootstrapDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-persist-"));
process.env.OVERTURE_STATE_DIR = bootstrapDir;
delete process.env.FREEBOOTARR_PROVIDER_KEY;
delete process.env.OVERTURE_PROVIDER_KEY;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

const dirs: string[] = [bootstrapDir];

type DbModule = typeof import("../src/db.js");
type MigrationsModule = typeof import("../src/migrations.js");
type PersistModule = typeof import("../src/persist/index.js");
type GrabRecord = import("../src/downloads/types.js").GrabRecord;
type DownloadState = import("../src/downloads/types.js").DownloadState;
type SendIntent = import("../src/downloads/types.js").SendIntent;

let dbmod: DbModule;
let migrations: MigrationsModule;
let persist: PersistModule;

before(async () => {
  dbmod = await import("../src/db.js");
  migrations = await import("../src/migrations.js");
  persist = await import("../src/persist/index.js");
  migrations.migrate();
});

after(() => {
  dbmod?.closeDb();
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function freshState(label: string): string {
  dbmod.closeDb();
  delete process.env.OVERTURE_DB;
  delete process.env.FREEBOOTARR_DB;
  delete process.env.OVERTURE_SKIP_MIGRATIONS;
  delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `freebootarr-persist-${label}-`));
  dirs.push(dir);
  process.env.OVERTURE_STATE_DIR = dir;
  return dir;
}

function objectNames(type: string): string[] {
  const rows = dbmod
    .db()
    .prepare("SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%'")
    .all(type) as { name: string }[];
  return rows.map((row) => row.name);
}

function grab(overrides: Partial<GrabRecord> = {}): GrabRecord {
  return {
    id: "grab-1",
    releaseId: "release-1",
    title: null,
    intentId: "",
    clientId: "",
    clientItemId: null,
    state: "queued",
    attempts: 0,
    lastSeenAt: 1_000,
    createdAt: 1_000,
    endReason: null,
    decisionId: null,
    ...overrides,
  };
}

/** A decision row the grab link may point at; foreign keys are enforced. */
function decisionRow(id: number): void {
  dbmod
    .db()
    .prepare(
      `INSERT INTO decisions (id, at_ms, media_type, subject_kind, subject_id, action, outcome)
       VALUES (?, epoch_ms(?), ?, ?, ?, ?, ?)`,
    )
    .run(id, "2026-12-04T00:00:00Z", "music", "release", `release-${id}`, "grab", "approved");
}

function intent(overrides: Partial<SendIntent> = {}): SendIntent {
  return {
    id: "intent-1",
    clientId: "qbittorrent",
    releaseId: "release-1",
    link: "magnet:?xt=urn:btih:abc",
    category: "tv",
    marker: "freebootarr-marker-1",
    expectedId: null,
    state: "pending",
    createdAt: 1_000,
    resolvedAt: null,
    ...overrides,
  };
}

test("a fresh database reaches the grab and import schema", () => {
  freshState("schema");
  const result = migrations.migrate();

  assert.equal(result.from, 0);
  assert.equal(result.to, migrations.LATEST_VERSION);

  const tables = objectNames("table");
  for (const table of ["grabs", "send_intents", "grab_attempts", "imports", "import_files"]) {
    assert.ok(tables.includes(table), `missing table ${table}`);
  }

  const indexes = objectNames("index");
  for (const index of [
    "idx_grabs_state",
    "idx_grabs_client_item",
    "idx_grabs_intent",
    "idx_grabs_created",
    "idx_send_intents_state",
    "idx_import_files_state",
  ]) {
    assert.ok(indexes.includes(index), `missing index ${index}`);
  }

  const triggers = objectNames("trigger");
  for (const trigger of ["imports_commit_requires_file_rows", "imports_committed_is_final"]) {
    assert.ok(triggers.includes(trigger), `missing trigger ${trigger}`);
  }

  assert.throws(
    () =>
      dbmod
        .db()
        .prepare(
          `INSERT INTO grabs (id, release_id, state, last_seen_at_ms, created_at_ms, updated_at_ms)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run("bad", "release-1", "invented", 0, 0, 0),
    /FOREIGN KEY constraint failed/i,
  );
});

test("a grab round-trips through the store and keeps every field", async () => {
  freshState("roundtrip");
  migrations.migrate();
  const store = new persist.SqlGrabStore({ now: () => 5_000 });

  const record = grab({ clientId: "qbittorrent", clientItemId: "abc123", state: "downloading" });
  await store.saveGrab(record);

  assert.deepEqual(await store.getGrab(record.id), record);
  assert.deepEqual(await store.listGrabs(), [record]);

  const updated = { ...record, state: "finished" as DownloadState, endReason: "finished" };
  await store.saveGrab(updated);
  assert.deepEqual(await store.getGrab(record.id), updated);
});

test("a transition appends one attempt row, and lastSeenAt alone appends none", async () => {
  freshState("attempts");
  migrations.migrate();
  let now = 10_000;
  const store = new persist.SqlGrabStore({ now: () => now });

  await store.saveGrab(grab());
  let attempts = await store.listAttempts("grab-1");
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0]?.attemptNo, 1);
  assert.equal(attempts[0]?.fromState, null);
  assert.equal(attempts[0]?.outcome, "queued");

  now += 1;
  await store.saveGrab(grab({ lastSeenAt: 20_000 }));
  assert.equal((await store.listAttempts("grab-1")).length, 1, "a poll is not a transition");

  now += 1;
  await store.saveGrab(
    grab({
      state: "sent",
      attempts: 1,
      clientId: "qbittorrent",
      intentId: "intent-1",
      clientItemId: "item-1",
      lastSeenAt: 21_000,
    }),
  );
  attempts = await store.listAttempts("grab-1");
  assert.equal(attempts.length, 2);
  assert.equal(attempts[1]?.attemptNo, 2);
  assert.equal(attempts[1]?.fromState, "queued");
  assert.equal(attempts[1]?.outcome, "sent");
  assert.equal(attempts[1]?.clientId, "qbittorrent");

  now += 1;
  await store.saveGrab(grab({ state: "queued", attempts: 2 }));
  attempts = await store.listAttempts("grab-1");
  assert.equal(attempts.length, 3, "a refused send attempt is a transition too");
  assert.equal(attempts[2]?.fromState, "sent");
  assert.equal(attempts[2]?.outcome, "queued");

  now += 1;
  await store.saveGrab(grab({ state: "failed", attempts: 2, endReason: "send-refused:auth" }));
  attempts = await store.listAttempts("grab-1");
  assert.equal(attempts.at(-1)?.outcome, "failed");
  assert.equal(attempts.at(-1)?.reasonCode, "send-refused");
  assert.equal(attempts.at(-1)?.reason, "auth");
});

test("an unknown grab or intent reads as null, never as an error", async () => {
  freshState("absent");
  migrations.migrate();
  const store = new persist.SqlGrabStore();

  assert.equal(await store.getGrab("missing"), null);
  assert.equal(await store.getIntent("missing"), null);
  assert.deepEqual(await store.listGrabs(), []);
  assert.deepEqual(await store.listIntents(), []);
});

test("a rejected transition leaves the row and the attempt log untouched", async () => {
  freshState("rejected");
  migrations.migrate();
  const store = new persist.SqlGrabStore({ now: () => 30_000 });

  const stored = grab({ state: "downloading", attempts: 2 });
  await store.saveGrab(stored);
  const logBefore = await store.listAttempts(stored.id);

  await assert.rejects(
    store.saveGrab(grab({ state: "failed", attempts: 1 })),
    (error: unknown) => error instanceof persist.PersistTransitionError && error.code === "invalid-transition",
  );
  assert.deepEqual(await store.getGrab(stored.id), stored);
  assert.deepEqual(await store.listAttempts(stored.id), logBefore);

  await assert.rejects(
    store.saveGrab(grab({ state: "invented" as DownloadState })),
    TypeError,
  );
  assert.deepEqual(await store.getGrab(stored.id), stored);
  assert.deepEqual(await store.listAttempts(stored.id), logBefore);
});

test("intents round-trip, settle once and list in insertion order", async () => {
  freshState("intents");
  migrations.migrate();
  const store = new persist.SqlGrabStore({ now: () => 40_000 });

  await store.saveIntent(intent());
  assert.deepEqual(await store.getIntent("intent-1"), intent());

  const resolved = intent({ state: "resolved", expectedId: "item-1", resolvedAt: 41_000 });
  await store.saveIntent(resolved);
  assert.deepEqual(await store.getIntent("intent-1"), resolved);

  await store.saveIntent(intent({ id: "intent-2" }));
  assert.deepEqual(
    (await store.listIntents()).map((row) => row.id),
    ["intent-1", "intent-2"],
  );

  await assert.rejects(
    store.saveIntent(intent({ state: "resolved", resolvedAt: null })),
    /pending intent has no resolvedAt/,
  );
});

test("closing and reopening the database returns the same grabs and intents", async () => {
  freshState("reopen");
  const { rotateSecrets, inspectSecrets, resetDefaultSecretStore } = await import("../src/secrets/index.js");
  resetDefaultSecretStore();
  migrations.migrate();
  const store = new persist.SqlGrabStore({ now: () => 50_000 });

  const record = grab({ state: "sent", attempts: 1, clientId: "client", clientItemId: "item" });
  const pending = intent();
  await store.saveGrab(record);
  await store.saveIntent(pending);
  const attempts = await store.listAttempts(record.id);
  const encrypted = () => dbmod.db().prepare("SELECT link FROM send_intents WHERE id = ?").get(pending.id)?.link;
  const beforeRotation = encrypted();
  assert.match(String(beforeRotation), /^freebootarr:v2:/);
  assert.equal(String(beforeRotation).includes(pending.link), false);
  assert.equal(rotateSecrets({ dryRun: true }).rewrapped.intent, 1);
  assert.equal(encrypted(), beforeRotation);
  assert.equal(rotateSecrets().rewrapped.intent, 1);
  assert.notEqual(encrypted(), beforeRotation);
  assert.equal(inspectSecrets().coverage.unreadable, 0);

  dbmod.closeDb();
  resetDefaultSecretStore();
  const reopened = new persist.SqlGrabStore();

  assert.deepEqual(await reopened.getGrab(record.id), record);
  assert.deepEqual(await reopened.getIntent(pending.id), pending);
  assert.deepEqual(await reopened.listAttempts(record.id), attempts);
});

test("a copied send envelope fails verification and rotation retains its key", async () => {
  freshState("intent-aad");
  const { resetDefaultSecretStore, rotateSecrets, inspectSecrets } = await import("../src/secrets/index.js");
  resetDefaultSecretStore();
  migrations.migrate();
  const store = new persist.SqlGrabStore();
  await store.saveIntent(intent());
  await store.saveIntent(intent({ id: "intent-2" }));
  dbmod.db().exec("UPDATE send_intents SET link = (SELECT link FROM send_intents WHERE id = 'intent-1') WHERE id = 'intent-2'");
  assert.deepEqual(inspectSecrets().unreadable.map(row => row.id), ["intent-2"]);
  const report = rotateSecrets();
  assert.equal(report.rewrapped.intent, 1);
  assert.equal(report.unreadable[0]?.scope, "intent");
  assert.deepEqual(report.retiredKeys, []);
  assert.equal(inspectSecrets().archivedKeys, 1);
  assert.deepEqual(await store.getIntent("intent-1"), intent());
  resetDefaultSecretStore();
});

test("the decision link round-trips, survives a transition, and cannot be cleared", async () => {
  freshState("decision-link");
  migrations.migrate();
  const store = new persist.SqlGrabStore({ now: () => 6_000 });

  decisionRow(12);
  const linked = grab({ decisionId: 12 });
  await store.saveGrab(linked);
  assert.equal(linked.decisionId, 12, "the record itself carries the link");
  assert.equal((await store.getGrab(linked.id))?.decisionId, 12, "and the store reads it back");

  const finished = { ...linked, state: "finished" as DownloadState, endReason: "finished" };
  await store.saveGrab(finished);
  assert.equal((await store.getGrab(linked.id))?.decisionId, 12, "a transition keeps the link");

  await assert.rejects(
    store.saveGrab({ ...finished, decisionId: null }),
    (error: unknown) =>
      error instanceof persist.PersistTransitionError && error.code === "invalid-transition",
    "a null must not drop a link the row already has",
  );
  assert.equal((await store.getGrab(linked.id))?.decisionId, 12, "the refused save changed nothing");
});

test("a grab without a decision round-trips as null", async () => {
  freshState("decision-absent");
  migrations.migrate();
  const store = new persist.SqlGrabStore({ now: () => 7_000 });

  const record = grab({ state: "sent", attempts: 1, clientId: "qbittorrent" });
  await store.saveGrab(record);
  assert.equal((await store.getGrab(record.id))?.decisionId, null);
});

test("a decision link that is not a positive integer is refused before any row is written", async () => {
  freshState("decision-invalid");
  migrations.migrate();
  const store = new persist.SqlGrabStore({ now: () => 8_000 });

  for (const decisionId of [0, -3, 1.5, Number.NaN]) {
    await assert.rejects(
      store.saveGrab(grab({ id: `grab-${String(decisionId)}`, decisionId })),
      /grab\.decisionId must be a positive integer or null/,
    );
  }
  await assert.rejects(
    store.saveGrab(grab({ id: "grab-undefined", decisionId: undefined as unknown as number })),
    TypeError,
  );
  assert.deepEqual(await store.listGrabs(), [], "a refused record writes no row");
});

test("a send writes grab.sent, a refusal writes grab.failed, and a poll writes neither", async () => {
  freshState("events");
  migrations.migrate();
  decisionRow(7);
  const store = new persist.SqlGrabStore({ now: () => 12_000 });

  await store.saveGrab(grab({ decisionId: 7 }));

  await store.saveGrab(
    grab({
      decisionId: 7,
      state: "sent",
      attempts: 1,
      clientId: "qbittorrent",
      intentId: "intent-1",
      clientItemId: "item-1",
      lastSeenAt: 13_000,
    }),
  );

  await store.saveGrab(
    grab({
      decisionId: 7,
      state: "failed",
      attempts: 2,
      clientId: "qbittorrent",
      intentId: "intent-1",
      endReason: "send-refused:auth",
      lastSeenAt: 14_000,
    }),
  );

  // A poll that only moves lastSeenAt is not a transition and must not repeat.
  await store.saveGrab(
    grab({
      decisionId: 7,
      state: "failed",
      attempts: 2,
      clientId: "qbittorrent",
      intentId: "intent-1",
      endReason: "send-refused:auth",
      lastSeenAt: 15_000,
    }),
  );

  const rows = dbmod
    .db()
    .prepare("SELECT type, payload_json FROM events WHERE type LIKE 'grab.%' ORDER BY id")
    .all() as unknown as { type: string; payload_json: string }[];
  assert.equal(rows.length, 2, "one sent and one failed, no duplicate from the poll");

  const sent = JSON.parse(rows[0]?.payload_json ?? "{}") as Record<string, unknown>;
  assert.deepEqual(
    { type: rows[0]?.type, decisionId: sent.decisionId, state: sent.state, attempts: sent.attempts },
    { type: "grab.sent", decisionId: 7, state: "sent", attempts: 1 },
  );

  const failed = JSON.parse(rows[1]?.payload_json ?? "{}") as Record<string, unknown>;
  assert.deepEqual(
    { type: rows[1]?.type, code: failed.code, reason: failed.reason, state: failed.state },
    { type: "grab.failed", code: "send-refused", reason: "auth", state: "failed" },
  );
});
