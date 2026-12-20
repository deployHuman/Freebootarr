import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { MemoryClient } from "../src/clients/memory.js";
import type { AddRequest, AddResult } from "../src/clients/types.js";
import { closeDb, db } from "../src/db.js";
import { recordDecision } from "../src/decisions.js";
import { GrabManager } from "../src/downloads/manager.js";
import {
  DOWNLOAD_STATES,
  GrabQuotaError,
  TERMINAL_DOWNLOAD_STATES,
  isTerminalDownloadState,
} from "../src/downloads/types.js";
import { migrate } from "../src/migrations.js";
import { SqlGrabStore } from "../src/persist/grabs.js";

const LINK = "magnet:?xt=urn:btih:1111111111111111111111111111111111111111";
const RELEASE = "fixture-release";
const FIRST = 1_700_000_000_000;
const LATER = FIRST + 10 * 60_000;
let stateDir: string;

beforeEach(() => {
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-grab-tx-"));
  process.env.FREEBOOTARR_STATE_DIR = stateDir;
  delete process.env.FREEBOOTARR_DB;
  delete process.env.OVERTURE_DB;
  delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;
  delete process.env.OVERTURE_SKIP_MIGRATIONS;
});

afterEach(() => {
  closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function decision(): number {
  return recordDecision({
    mediaType: "movie", subjectKind: "movie", subjectId: RELEASE, action: "grab", outcome: "approved",
  }).id;
}

class CountingClient extends MemoryClient {
  calls = 0;

  override async add(request: AddRequest): Promise<AddResult> {
    this.calls += 1;
    return super.add(request);
  }
}

function manager(store: SqlGrabStore, clients: readonly MemoryClient[], at = FIRST): GrabManager {
  return new GrabManager({ store, clients, now: () => at, protocolOf: () => "torrent" });
}

test("a failed admission rolls back the grab before contacting the downloader", async () => {
  migrate();
  const store = new SqlGrabStore({ now: () => FIRST });
  const client = new CountingClient({ id: "first" });
  db().exec(`
    CREATE TRIGGER fixture_fail_admission BEFORE INSERT ON send_intents
    BEGIN SELECT RAISE(ABORT, 'admission failed'); END;
  `);

  const request = {
    releaseId: RELEASE, link: LINK, decisionId: decision(),
    quota: { maxGrabs: 1, windowMs: 60_000 },
  };
  await assert.rejects(manager(store, [client]).grab(request), /admission failed/);

  assert.equal(client.calls, 0);
  assert.deepEqual(await store.listGrabs(), []);
  assert.deepEqual(await store.listIntents(), []);
  db().exec("DROP TRIGGER fixture_fail_admission");
  assert.equal((await manager(store, [client]).grab(request)).state, "sent");
});

test("restart adopts an accepted send onto the original approved grab after settlement rolls back", async () => {
  migrate();
  const store = new SqlGrabStore({ now: () => FIRST });
  const client = new CountingClient({ id: "first" });
  const decisionId = decision();
  db().exec(`
    CREATE TRIGGER fixture_fail_settlement BEFORE UPDATE OF state ON send_intents
    WHEN NEW.state = 'resolved'
    BEGIN SELECT RAISE(ABORT, 'settlement interrupted'); END;
  `);
  await assert.rejects(
    manager(store, [client]).grab({ releaseId: RELEASE, link: LINK, decisionId }),
    /settlement interrupted/,
  );
  assert.equal(client.calls, 1, "the downloader accepted before the process stopped");
  const [original] = await store.listGrabs();
  assert.ok(original);
  const intent = await store.getIntent(original.intentId);
  assert.equal(intent?.grabId, original.id);
  assert.equal(intent?.state, "pending");
  assert.equal(original.decisionId, decisionId);
  assert.equal(original.state, "queued");
  assert.equal(original.clientItemId, null);
  assert.equal((await store.listAttempts(original.id)).length, 1, "no partial settlement history");
  db().exec("DROP TRIGGER fixture_fail_settlement");
  closeDb();

  const reopened = new SqlGrabStore({ now: () => LATER });
  const [first, second] = await Promise.all([
    manager(reopened, [client], LATER).reconcile(),
    manager(new SqlGrabStore({ now: () => LATER }), [client], LATER).reconcile(),
  ]);
  const outcomes = [...first, ...second];
  assert.equal(outcomes.length, 1, "only one poll settles the pending intent");
  assert.equal(outcomes[0]?.outcome, "adopted");
  assert.equal(outcomes[0]?.grabId, original.id);
  const landed = await reopened.getGrab(original.id);
  assert.equal(landed?.decisionId, decisionId);
  assert.equal(landed?.clientItemId, (await client.list())[0]?.id);
  assert.equal((await reopened.getIntent(original.intentId))?.state, "resolved");
  assert.equal((await reopened.listGrabs()).length, 1);
  assert.equal(client.calls, 1, "the restart never sends the release again");
});

test("a concurrent same-release request cannot send to a second client", async () => {
  migrate();
  const store = new SqlGrabStore({ now: () => FIRST });
  const contenderStore = new SqlGrabStore({ now: () => FIRST });
  let notifyStarted: () => void = () => undefined;
  let releaseResponse: () => void = () => undefined;
  const started = new Promise<void>((resolve) => { notifyStarted = resolve; });
  const response = new Promise<void>((resolve) => { releaseResponse = resolve; });
  class PausedAccept extends CountingClient {
    override async add(request: AddRequest): Promise<AddResult> {
      const result = await super.add(request);
      notifyStarted();
      await response;
      return result;
    }
  }
  const first = new PausedAccept({ id: "first" });
  const second = new CountingClient({ id: "second" });
  const decisionId = decision();
  const initial = manager(store, [first]).grab({ releaseId: RELEASE, link: LINK, decisionId });
  try {
    await Promise.race([started, initial]);
    const [admitted] = await contenderStore.listGrabs();
    assert.ok(admitted);
    assert.equal(admitted.decisionId, decisionId);
    assert.equal((await contenderStore.getIntent(admitted.intentId))?.grabId, admitted.id);
    // Even if local time moves past the grace period, the outbound call in
    // this process has not been lost and a poll must not abandon or adopt it.
    assert.deepEqual(await manager(contenderStore, [first], LATER).reconcile(), []);
    const duplicate = await manager(contenderStore, [second]).grab({ releaseId: RELEASE, link: LINK });
    assert.equal(duplicate.id, admitted.id);
    assert.equal(second.calls, 0);
  } finally {
    releaseResponse();
    await initial;
  }
  assert.equal((await store.listGrabs()).length, 1);
  assert.equal((await store.listIntents()).length, 1);
});

test("parallel different-release admissions share one durable quota window", async () => {
  migrate();
  const store = new SqlGrabStore({ now: () => FIRST });
  const contenderStore = new SqlGrabStore({ now: () => FIRST });
  const first = new CountingClient({ id: "first" });
  const second = new CountingClient({ id: "second" });
  const quota = { maxGrabs: 1, windowMs: 60_000 };
  const outcomes = await Promise.allSettled([
    manager(store, [first]).grab({ releaseId: "one", link: LINK, quota }),
    manager(contenderStore, [second]).grab({ releaseId: "two", link: LINK, quota }),
  ]);

  const allowed = outcomes.find((result) => result.status === "fulfilled");
  assert.ok(allowed);
  const refused = outcomes.find((result) => result.status === "rejected");
  assert.ok(refused?.reason instanceof GrabQuotaError);
  assert.deepEqual([refused.reason.used, refused.reason.limit, refused.reason.windowMs], [1, 1, quota.windowMs]);
  assert.equal(first.calls + second.calls, 1, "the denied request never reaches a downloader");
  assert.equal((await store.listGrabs()).length, 1);
  assert.equal((await store.listIntents()).length, 1);

  const duplicate = await manager(store, [first, second]).grab({
    releaseId: allowed.value.releaseId, link: LINK, quota,
  });
  assert.equal(duplicate.id, allowed.value.id, "reusing an admitted grab does not consume another slot");
  assert.equal(first.calls + second.calls, 1);

  const later = FIRST + quota.windowMs + 1;
  const afterWindow = await manager(new SqlGrabStore({ now: () => later }), [second], later).grab({
    releaseId: allowed.value.releaseId === "one" ? "two" : "one", link: LINK, quota,
  });
  assert.equal(afterWindow.state, "sent", "the earlier admission expires from the quota window");
});

test("failover keeps the original quota charge", async () => {
  migrate();
  const store = new SqlGrabStore({ now: () => FIRST });
  const first = new CountingClient({ id: "first" });
  const second = new CountingClient({ id: "second" });
  first.failWith("auth");

  const grab = await manager(store, [first, second]).grab({
    releaseId: RELEASE, link: LINK, quota: { maxGrabs: 1, windowMs: 60_000 },
  });

  assert.equal(grab.state, "sent");
  assert.equal(grab.clientId, "second");
  assert.equal((await store.listGrabs()).length, 1);
  assert.deepEqual((await store.listIntents()).map((intent) => intent.state), ["abandoned", "resolved"]);
});

test("the listActive SQL state set matches the terminal predicate", async () => {
  migrate();
  const store = new SqlGrabStore({ now: () => FIRST });
  for (const state of DOWNLOAD_STATES) {
    await store.saveGrab({
      id: `state-${state}`,
      releaseId: `release-${state}`,
      intentId: "",
      clientId: "",
      clientItemId: null,
      state,
      attempts: 0,
      lastSeenAt: FIRST,
      createdAt: FIRST,
      endReason: null,
      decisionId: null,
    });
  }

  const active = (await store.listActive()).map((grab) => grab.state).sort();
  assert.deepEqual(
    active,
    DOWNLOAD_STATES.filter((state) => !isTerminalDownloadState(state)).sort(),
    "the SQL literals in ACTIVE_STATE_FILTER are the written form of the predicate",
  );
  for (const state of TERMINAL_DOWNLOAD_STATES) {
    assert.equal(active.includes(state), false, `${state} is terminal and must not be active`);
  }
  assert.deepEqual(
    (await store.listGrabs()).length,
    DOWNLOAD_STATES.length,
    "history keeps every row listActive filtered out",
  );
});

test("intent reads are narrow: pending, per-client counts and the latest for a pair", async () => {
  migrate();
  const store = new SqlGrabStore({ now: () => FIRST });
  const client = new CountingClient({ id: "first" });
  const grab = await manager(store, [client]).grab({
    releaseId: RELEASE,
    link: LINK,
    decisionId: decision(),
  });

  assert.deepEqual(
    await store.listPendingIntents(),
    [],
    "a settled send is not a reconcile candidate",
  );
  assert.equal((await store.countIntentsByClient()).get("first"), 1);
  const latest = await store.latestIntentFor(RELEASE, "first");
  assert.ok(latest !== null);
  assert.equal(latest.expectedId, grab.clientItemId);
  assert.equal(latest.state, "resolved");

  const byIntent = await store.findByIntent(grab.intentId);
  assert.equal(byIntent?.id, grab.id, "the grab behind an intent is found without the ledger");
});

test("a grab keeps the release title through later updates", async () => {
  migrate();
  const store = new SqlGrabStore({ now: () => FIRST });
  const client = new CountingClient({ id: "first" });
  const grab = await manager(store, [client]).grab({
    releaseId: RELEASE,
    link: LINK,
    title: "Ebenezer.2026.HC.1080p.WEB-DL",
    decisionId: decision(),
  });

  assert.equal(grab.title, "Ebenezer.2026.HC.1080p.WEB-DL");
  const stored = await store.getGrab(grab.id);
  assert.equal(stored?.title, "Ebenezer.2026.HC.1080p.WEB-DL");

  assert.ok(stored);
  await store.saveGrab({ ...stored, state: "downloading", title: null });
  assert.equal((await store.getGrab(grab.id))?.title, "Ebenezer.2026.HC.1080p.WEB-DL");
});
