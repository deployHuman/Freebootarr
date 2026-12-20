/**
 * A restart, end to end: a process that dies mid-run must leave the history
 * saying so, and the next process must run the next slot once instead of
 * repeating the interrupted one.
 *
 * Two apps share one state directory in one process. `@freebootarr/core` keeps
 * a single database connection and this file opens it once, so the restart
 * under test is the scheduler and its run document: the first app is dropped
 * without `scheduler.stop()`, which leaves the running row and its slot claim
 * exactly as a crash would.
 *
 * The clock and the timers are injected, so "the next tick" is a timer the test
 * fires rather than a minute the test waits. Everything else — the router, the
 * store, the composition — is the real one.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import type {
  JobDefinition,
  JobScheduler,
  JobRunStore,
  SchedulerClearTimer,
  SchedulerSetTimer,
} from "../../core/src/jobs/index.js";

import type { AppOptions } from "../src/app.js";
import type { JobsDeps } from "../src/jobs.js";
import { callJson, postJson, type E2eApp } from "./e2e-support.js";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-e2e-jobs-restart-"));
const runsFile = path.join(stateDir, "jobs", "runs.json");
const START = Date.parse("2026-12-05T12:00:00Z");

let now = START;
let core: typeof import("@freebootarr/core");
let createApp: typeof import("../src/app.js").createApp;
let createScheduler: typeof import("../../core/src/jobs/scheduler.js").JobScheduler;
let createStore: typeof import("../../core/src/jobs/store.js").JobRunStore;

interface Booted extends E2eApp {
  /** Drop the server without stopping its scheduler: the scheduler's crash. */
  crash(): Promise<void>;
}

async function boot(options: AppOptions): Promise<Booted> {
  const app = createApp(options);
  const server = http.createServer((request, response) => {
    void app(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  const stop = (): Promise<void> => new Promise((resolve) => server.close(() => resolve()));
  return {
    base: `http://127.0.0.1:${address.port}`,
    core,
    stateDir,
    close: stop,
    async crash() {
      server.closeAllConnections();
      await stop();
    },
  };
}

interface FakeTimers {
  readonly setTimer: SchedulerSetTimer;
  readonly clearTimer: SchedulerClearTimer;
  fireNext(): void;
  size(): number;
}

function fakeTimers(): FakeTimers {
  let nextId = 1;
  const timers = new Map<number, { readonly callback: () => void; readonly dueAt: number }>();
  return {
    setTimer: (callback, ms) => {
      const id = nextId;
      nextId += 1;
      timers.set(id, { callback, dueAt: now + ms });
      return id;
    },
    clearTimer: (handle) => {
      timers.delete(Number(handle));
    },
    fireNext: () => {
      const next = [...timers.entries()].sort((left, right) => left[1].dueAt - right[1].dueAt)[0];
      if (next === undefined) throw new Error("no timer to fire");
      timers.delete(next[0]);
      next[1].callback();
    },
    size: () => timers.size,
  };
}

function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function restartJob(handler: JobDefinition["handler"]): JobDefinition {
  return {
    id: "restart-job",
    label: "Restart job",
    description: "a job the restart spec drives by hand",
    everyMs: 60_000,
    handler,
  };
}

interface Wiring {
  readonly scheduler: JobScheduler;
  readonly store: JobRunStore;
  readonly timers: FakeTimers;
}

function wiring(
  handler: JobDefinition["handler"],
  file = runsFile,
  defaultTimeoutMs?: number,
): Wiring {
  const timers = fakeTimers();
  const store = new createStore({ file, clock: () => now });
  const scheduler = new createScheduler({
    jobs: [restartJob(handler)],
    store,
    clock: () => now,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    emit: () => undefined,
    ...(defaultTimeoutMs === undefined ? {} : { defaultTimeoutMs }),
  });
  return { scheduler, store, timers };
}

/**
 * The app reads and writes these through `handleJobs`; the cast exists because
 * the package export points at `dist`, which the coordinator builds after this
 * group, while the spec must drive the source it is checking.
 */
function jobsOf(wired: Wiring): JobsDeps {
  return { scheduler: wired.scheduler, store: wired.store } as unknown as JobsDeps;
}

let first: Booted | null = null;
let second: Booted | null = null;

before(async () => {
  process.env.OVERTURE_STATE_DIR = stateDir;
  delete process.env.OVERTURE_DB;
  delete process.env.FREEBOOTARR_DB;
  delete process.env.OVERTURE_SKIP_MIGRATIONS;
  delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;
  core = await import("@freebootarr/core");
  core.migrate();
  ({ createApp } = await import("../src/app.js"));
  ({ JobScheduler: createScheduler } = await import("../../core/src/jobs/scheduler.js"));
  ({ JobRunStore: createStore } = await import("../../core/src/jobs/store.js"));
});

after(async () => {
  if (first !== null) await first.close();
  if (second !== null) await second.close();
  core.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

test("a crash mid-run is interrupted, and the restart runs the next slot exactly once", async () => {
  let firstCalls = 0;
  const hang = new Promise<void>(() => undefined);
  const firstWiring = wiring(() => {
    firstCalls += 1;
    return hang;
  });

  first = await boot({ uiDir: null, jobs: jobsOf(firstWiring) });
  const started = await postJson(first, "/api/jobs/start", {});
  assert.equal(started.status, 200, JSON.stringify(started.body));

  // The first scheduled tick starts a run whose handler never settles.
  now += 60_000;
  firstWiring.timers.fireNext();
  await settle();
  assert.equal(firstCalls, 1);

  const running = await callJson(first, "/api/jobs/runs?jobId=restart-job");
  assert.equal(running.status, 200);
  assert.equal(running.body.runs.length, 1);
  assert.equal(running.body.runs[0].status, "running");
  const interruptedId = running.body.runs[0].id as string;

  await first.crash();
  assert.equal(firstWiring.scheduler.isRunning(), true, "a crash does not stop the scheduler");

  let secondCalls = 0;
  const secondWiring = wiring(() => {
    secondCalls += 1;
    return { restarted: true };
  });
  assert.equal(
    secondWiring.store.reconciledOnOpen.length,
    1,
    "opening the history closes the run the dead process left behind",
  );

  second = await boot({ uiDir: null, jobs: jobsOf(secondWiring) });

  const history = await callJson(second, "/api/jobs/runs?jobId=restart-job");
  assert.equal(history.status, 200);
  assert.equal(history.body.runs.length, 1, "the interrupted run is kept, not deleted");
  assert.equal(history.body.runs[0].id, interruptedId);
  assert.equal(history.body.runs[0].status, "failed");
  assert.match(history.body.runs[0].error, /^interrupted:/);
  assert.equal(typeof history.body.runs[0].finishedAt, "string");

  const restarted = await postJson(second, "/api/jobs/start", {});
  assert.equal(restarted.status, 200, JSON.stringify(restarted.body));
  assert.equal(secondCalls, 0, "the claimed slot must not run a second time");
  assert.equal(secondWiring.timers.size(), 1);
  assert.equal(
    secondWiring.scheduler.list()[0]?.nextDue,
    new Date(now + 60_000).toISOString(),
  );

  now += 60_000;
  secondWiring.timers.fireNext();
  await settle();

  assert.equal(secondCalls, 1, "exactly one new run on the next tick");
  const after = await callJson(second, "/api/jobs/runs?jobId=restart-job");
  assert.equal(after.body.runs.length, 2);
  assert.equal(after.body.runs[0].status, "ok");
  assert.deepEqual(after.body.runs[0].summary, { restarted: true });
  assert.equal(after.body.runs[1].id, interruptedId);
  assert.equal(after.body.runs[1].status, "failed");
  assert.match(after.body.runs[1].error, /^interrupted:/);

  const reopened = new createStore({ file: runsFile, clock: () => now });
  assert.equal(reopened.reconciledOnOpen.length, 0, "a second open changes nothing");
  assert.equal(reopened.list({ jobId: "restart-job" }).length, 2);
});

test("a recorded timeout still drains the handler at shutdown", async () => {
  let enter = (): void => undefined;
  let release = (): void => undefined;
  const entered = new Promise<void>((resolve) => { enter = resolve; });
  const work = new Promise<void>((resolve) => { release = resolve; });
  const file = path.join(stateDir, "jobs", "shutdown-runs.json");
  const runtime = wiring(() => {
    enter();
    return work;
  }, file, 100);
  const app = await boot({ uiDir: null, jobs: jobsOf(runtime) });
  try {
    const started = await postJson(app, "/api/jobs/start", {});
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const pending = postJson(app, "/api/jobs/restart-job/run", {});
    await Promise.race([
      entered,
      pending.then((reply) => assert.fail(`the run answered before its handler entered: ${JSON.stringify(reply.body)}`)),
    ]);
    now += 100;
    runtime.timers.fireNext();
    const timedOut = await pending;
    assert.equal(timedOut.status, 200, JSON.stringify(timedOut.body));
    assert.equal(timedOut.body.run.status, "timed-out");
    const running = await callJson(app, "/api/jobs");
    assert.equal(running.body.jobs[0].running, true, "the handler ignored its timeout");

    // The normal operator stop can still be followed by another start. The
    // process's shutdown is different: it closes work admission and waits.
    let drained = false;
    const drain = runtime.scheduler.shutdown().then(() => { drained = true; });
    await settle();
    assert.equal(runtime.timers.size(), 0);
    assert.equal(drained, false);
    await assert.rejects(runtime.scheduler.runNow("restart-job"), /shutting down/);
    release();
    await drain;

    const stopped = await callJson(app, "/api/jobs");
    assert.equal(stopped.body.running, false);
    assert.equal(stopped.body.jobs[0].running, false);
    const persisted = new createStore({ file, clock: () => now });
    assert.equal(persisted.reconciledOnOpen.length, 0);
    assert.deepEqual(persisted.list(), [timedOut.body.run], "the timeout remains the terminal record");
  } finally {
    release();
    await runtime.scheduler.shutdown();
    await app.close();
  }
});
