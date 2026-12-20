/**
 * The `download-poll` job wired to the grab manager.
 *
 * This is the scheduler half of the acquisition pipeline: a grab the route
 * sent is reconciled and observed on the job's own clock, its stored state
 * advances through the client's states, and the run history carries the
 * summary. The store and the client are the core's memory implementations, the
 * clock is a number this test moves, and nothing touches a network or real
 * time.
 *
 * The absence test deliberately relies on the handler keeping *one* manager
 * between ticks: a fresh manager would restart the absent-read streak every
 * run and never reach the vanish window.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(process.cwd(), ".tmp-jobs-acquisition-"));
process.env.FREEBOOTARR_STATE_DIR = stateDir;
delete process.env.OVERTURE_STATE_DIR;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("@freebootarr/core");
type JobsModule = typeof import("../src/jobs.js");
type AcquisitionModule = typeof import("../src/acquisition.js");
type AcquisitionDeps = import("../src/acquisition.js").AcquisitionDeps;
type DownloadPollSummary = import("../src/jobs.js").DownloadPollSummary;

const BASE = Date.parse("2026-12-04T12:00:00.000Z");

let core: Core;
let jobs: JobsModule;
let acquisition: AcquisitionModule;
let service: import("@freebootarr/core").ProviderService;
let runFiles = 0;

before(async () => {
  core = await import("@freebootarr/core");
  core.migrate();
  jobs = await import("../src/jobs.js");
  acquisition = await import("../src/acquisition.js");
  service = new core.ProviderService({ logger: core.NOOP_LOGGER });
});

after(() => {
  core.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function magnet(character: string): string {
  return `magnet:?xt=urn:btih:${character.repeat(40)}`;
}

interface Rig {
  readonly deps: AcquisitionDeps;
  readonly store: import("@freebootarr/core").MemoryGrabStore;
  readonly scheduler: import("@freebootarr/core").JobScheduler;
  readonly runs: import("@freebootarr/core").JobRunStore;
  setNow(at: number): void;
}

/**
 * One isolated poll composition. Passing `undefined` leaves the client seam
 * absent, which is the production path through the provider registry.
 */
function rig(clients?: readonly import("@freebootarr/core").DownloadClient[]): Rig {
  const store = new core.MemoryGrabStore();
  const deps: AcquisitionDeps = {
    store,
    service,
    ...(clients === undefined ? {} : { clients }),
  };
  let now = BASE;
  runFiles += 1;
  const created = jobs.createJobsDeps({
    file: path.join(stateDir, "runs", `${runFiles}.json`),
    jobs: jobs.createJobDefinitions(deps),
    clock: () => now,
    setTimer: () => 1,
    clearTimer: () => undefined,
    emit: () => undefined,
  });
  return {
    deps,
    store,
    scheduler: created.scheduler,
    runs: created.store,
    setNow: (at) => {
      now = at;
    },
  };
}

function summaryOf(run: import("@freebootarr/core").JobRun): DownloadPollSummary {
  assert.equal(run.status, "ok", run.error ?? "the poll run should succeed");
  assert.ok(run.summary !== null, "the poll always returns a summary");
  return run.summary as unknown as DownloadPollSummary;
}

function firstGrab(summary: DownloadPollSummary): import("../src/jobs.js").GrabObservationView {
  const outcome = summary.outcomes?.[0];
  if (outcome === undefined || outcome.kind !== "grab") {
    assert.fail("the tick's first outcome is a grab observation");
  }
  return outcome;
}

test("a sent grab advances to downloading, and the summary counts it", async () => {
  const client = new core.MemoryClient({ id: "memory-client" });
  const rigged = rig([client]);

  const built = acquisition.buildGrabManager(rigged.deps, {
    protocol: "torrent",
    now: () => BASE,
  });
  const grab = await built.manager.grab({ releaseId: "rel-advance", link: magnet("a") });
  assert.equal(grab.state, "sent");
  assert.ok(grab.clientItemId !== null, "a sent grab knows the client's item id");
  client.advance(grab.clientItemId, "downloading", { progress: 0.25 });

  const summary = summaryOf(await rigged.scheduler.runNow("download-poll"));
  assert.equal(summary.wired, true);
  assert.equal(summary.reconciled, 0, "the intent is already resolved");
  assert.equal(summary.observed, 1);
  assert.deepEqual(summary.outcomes, [
    {
      kind: "grab",
      grabId: grab.id,
      releaseId: "rel-advance",
      state: "downloading",
      reason: null,
    },
  ]);

  const stored = await rigged.store.getGrab(grab.id);
  assert.equal(stored?.state, "downloading");
  assert.equal(stored?.endReason, null);
  assert.equal(stored?.lastSeenAt, BASE);

  const recorded = rigged.runs.last("download-poll");
  assert.equal(recorded?.status, "ok");
  assert.deepEqual(recorded?.summary, summary, "the run history is the record");
});

test("a second poll with no client change is idempotent", async () => {
  const client = new core.MemoryClient({ id: "memory-client" });
  const rigged = rig([client]);

  const built = acquisition.buildGrabManager(rigged.deps, {
    protocol: "torrent",
    now: () => BASE,
  });
  const grab = await built.manager.grab({ releaseId: "rel-steady", link: magnet("b") });
  assert.ok(grab.clientItemId !== null);
  client.advance(grab.clientItemId, "downloading", { progress: 0.5 });

  summaryOf(await rigged.scheduler.runNow("download-poll"));
  rigged.setNow(BASE + 30_000);
  const second = summaryOf(await rigged.scheduler.runNow("download-poll"));

  assert.equal(second.reconciled, 0);
  assert.equal(second.observed, 1);
  assert.equal(firstGrab(second).state, "downloading");
  const stored = await rigged.store.getGrab(grab.id);
  assert.equal(stored?.state, "downloading", "a quiet poll does not move the state");
  assert.equal(stored?.endReason, null);
  assert.equal(stored?.lastSeenAt, BASE + 30_000);
});

test("reconcile settles a pending intent and observe reads the adopted job in the same tick", async () => {
  const client = new core.MemoryClient({ id: "memory-client" });
  const rigged = rig([client]);

  const item = client.seed({
    id: "item-adopted",
    name: "An adopted release",
    state: "downloading",
    progress: 0.4,
  });
  await rigged.store.saveIntent({
    id: "intent-pending",
    clientId: client.id,
    releaseId: "rel-adopt",
    link: magnet("c"),
    category: null,
    marker: "freebootarr-test-marker",
    expectedId: item.id,
    state: "pending",
    createdAt: BASE - 11 * 60_000,
    resolvedAt: null,
  });

  const summary = summaryOf(await rigged.scheduler.runNow("download-poll"));
  assert.equal(summary.wired, true);
  assert.equal(summary.reconciled, 1);
  assert.equal(summary.observed, 1, "adoption happens before observe, so the new grab is read");

  const intentOutcome = summary.outcomes?.[0];
  if (intentOutcome === undefined || intentOutcome.kind !== "intent") {
    assert.fail("the first outcome is the reconciled intent");
  }
  assert.equal(intentOutcome.intentId, "intent-pending");
  assert.equal(intentOutcome.outcome, "adopted");
  assert.equal(intentOutcome.clientItemId, "item-adopted");
  assert.equal(typeof intentOutcome.grabId, "string");

  const observation = summary.outcomes?.[1];
  assert.equal(observation?.kind, "grab");
  assert.equal(observation?.state, "downloading");

  const intent = await rigged.store.getIntent("intent-pending");
  assert.equal(intent?.state, "resolved");
  const grabs = await rigged.store.listGrabs();
  assert.equal(grabs.length, 1);
  assert.equal(grabs[0]?.releaseId, "rel-adopt");
  assert.equal(grabs[0]?.state, "downloading");
  assert.equal(grabs[0]?.clientItemId, "item-adopted");
});

test("an empty provider registry is a truthful no-op, not a failure", async () => {
  const rigged = rig(undefined);

  const run = await rigged.scheduler.runNow("download-poll");
  assert.equal(run.status, "ok");
  assert.deepEqual(run.summary, {
    wired: false,
    reason: "no download clients configured",
    reconciled: 0,
    observed: 0,
    requeued: 0,
  });
  assert.equal((await rigged.store.listGrabs()).length, 0);
});

test("a grab the client stops reporting vanishes after the absence window", async () => {
  const client = new core.MemoryClient({ id: "memory-client" });
  const rigged = rig([client]);

  const built = acquisition.buildGrabManager(rigged.deps, {
    protocol: "torrent",
    now: () => BASE,
  });
  const grab = await built.manager.grab({ releaseId: "rel-vanish", link: magnet("d") });
  assert.ok(grab.clientItemId !== null);
  await client.remove(grab.clientItemId);

  // Defaults: three absent reads spanning two minutes for a just-sent job.
  const first = summaryOf(await rigged.scheduler.runNow("download-poll"));
  assert.equal(firstGrab(first).reason, "client-unreachable");
  assert.equal((await rigged.store.getGrab(grab.id))?.state, "sent");

  rigged.setNow(BASE + 2 * 60_000);
  const second = summaryOf(await rigged.scheduler.runNow("download-poll"));
  assert.equal(firstGrab(second).reason, "client-unreachable");

  rigged.setNow(BASE + 2 * 60_000 + 1);
  const third = summaryOf(await rigged.scheduler.runNow("download-poll"));
  assert.equal(firstGrab(third).state, "vanished");
  assert.equal(firstGrab(third).reason, "never-seen");

  const stored = await rigged.store.getGrab(grab.id);
  assert.equal(stored?.state, "vanished");
  assert.equal(stored?.endReason, "never-seen");
});

test("a grab that ends failed returns its wanted item to wanted", async () => {
  const client = new core.MemoryClient({ id: "memory-client" });
  const store = new core.MemoryGrabStore();
  const wantedStore = new core.WantedStore({
    directory: path.join(stateDir, "wanted-requeue"),
    clock: () => "2026-12-04T12:00:00.000Z",
  });
  const added = wantedStore.add(
    {
      domainId: "tv.episode",
      mediaType: "tv",
      subjectKind: "episode",
      subjectId: "tmdb:456:s27e9",
      subjectName: "The Simpsons S27E9",
      state: "wanted",
      reason: null,
      runId: null,
      at: "2026-12-04T12:00:00.000Z",
    },
    "test",
  );
  wantedStore.setState(
    added.item.id,
    "grabbed",
    "grabbed by job:wanted-acquire",
    "job:wanted-acquire",
  );
  const decisionId = core.recordDecision({
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "tmdb:456:s27e9",
    subjectName: "The Simpsons S27E9",
    action: "grab",
    outcome: "approved",
  }).id;
  const item = client.seed({
    id: "item-failed",
    name: "The.Simpsons.S27E09.1080p.WEB.H264-BATV",
    state: "downloading",
    progress: 0.1,
  });
  await store.saveGrab({
    id: "grab-requeue",
    releaseId: "release-requeue",
    intentId: "intent-requeue",
    clientId: client.id,
    clientItemId: item.id,
    state: "downloading",
    attempts: 1,
    lastSeenAt: BASE,
    createdAt: BASE,
    endReason: null,
    decisionId,
  });
  client.advance(item.id, "failed");

  const handler = jobs.createDownloadPollHandler(
    { store, service, clients: [client] },
    { wantedStore },
  );
  const summary = (await handler({
    now: BASE,
    signal: new AbortController().signal,
    log: core.NOOP_LOGGER,
    emit: () => undefined,
  })) as DownloadPollSummary;

  assert.equal(summary.requeued, 1);
  assert.equal((await store.getGrab("grab-requeue"))?.state, "failed");
  const requeued = wantedStore.get(added.item.id);
  assert.equal(requeued?.state, "wanted");
  assert.match(requeued?.reason ?? "", /grab failed/);

  const another = new core.WantedStore({
    directory: path.join(stateDir, "wanted-requeue"),
    clock: () => "2026-12-04T12:00:00.000Z",
  });
  assert.equal(another.get(added.item.id)?.state, "wanted", "the requeue is persisted");
});

test("createJobDefinitions keeps the four shipped jobs and lets a caller replace a slot", async () => {
  const rigged = rig([new core.MemoryClient({ id: "memory-client" })]);
  const definitions = jobs.createJobDefinitions(rigged.deps, {
    cleanup: async () => ({ wired: true, replaced: true }),
  });

  assert.deepEqual(
    definitions.map((definition) => definition.id),
    [...core.DEFAULT_JOB_IDS],
  );
  const poll = definitions.find((definition) => definition.id === "download-poll");
  assert.equal(poll?.everyMs, 30_000, "the cadence stays in one home");
  const cleanup = definitions.find((definition) => definition.id === "cleanup");
  const context: import("@freebootarr/core").JobContext = {
    now: BASE,
    signal: new AbortController().signal,
    log: core.NOOP_LOGGER,
    emit: () => undefined,
  };
  assert.deepEqual(await cleanup?.handler(context), { wired: true, replaced: true });
});

test("the default cleanup job runs the recovery prune", async () => {
  const rigged = rig();
  const definitions = jobs.createJobDefinitions(rigged.deps);
  const cleanup = definitions.find((definition) => definition.id === "cleanup");
  const context: import("@freebootarr/core").JobContext = {
    now: BASE,
    signal: new AbortController().signal,
    log: core.NOOP_LOGGER,
    emit: () => undefined,
  };
  assert.deepEqual(await cleanup?.handler(context), {
    wired: true,
    removed: 0,
    kept: 0,
    refused: 0,
    bytesFreed: 0,
  });
});
