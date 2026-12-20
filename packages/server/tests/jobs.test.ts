/**
 * The jobs router, mounted on a bare HTTP server so the test exercises the same
 * `handleJobs` contract `app.ts` will mount.
 *
 * Timers are injected and the run file is a temporary one, so nothing here
 * waits on real time or touches the default state directory.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

import { DEFAULT_JOB_IDS, type JobDefinition } from "@freebootarr/core";
import { createJobsDeps, handleJobs, type JobsDeps } from "../src/jobs.js";
import { HttpError } from "../src/http.js";

const root = fs.mkdtempSync(path.join(process.cwd(), ".tmp-jobs-route-"));

interface Reply {
  status: number;
  data: any;
  headers: Headers;
}

let deps: JobsDeps;
let server: http.Server;
let base: string;
const timers = new Set<number>();
let timerId = 1;

before(async () => {
  const jobs: JobDefinition[] = [
    {
      id: "alpha",
      label: "Alpha",
      description: "first test job",
      everyMs: 60_000,
      handler: async () => ({ touched: true }),
    },
    {
      id: "beta",
      label: "Beta",
      description: "second test job",
      everyMs: 30_000,
      handler: async () => {
        throw new Error("beta failed");
      },
    },
  ];

  deps = createJobsDeps({
    file: path.join(root, "runs.json"),
    jobs,
    emit: () => undefined,
    setTimer: () => {
      const id = timerId;
      timerId += 1;
      timers.add(id);
      return id;
    },
    clearTimer: (handle) => {
      timers.delete(Number(handle));
    },
  });

  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    void handleJobs(request, response, url, url.pathname, request.method ?? "GET", deps)
      .then((handled) => {
        if (handled || response.headersSent) return;
        response.writeHead(404, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "not found" } }));
      })
      .catch((error: unknown) => {
        if (response.headersSent) {
          response.destroy();
          return;
        }
        const status = error instanceof HttpError ? error.status : 500;
        const message = error instanceof Error ? error.message : String(error);
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message } }));
      });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  deps.scheduler.stop();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(root, { recursive: true, force: true });
});

async function call(route: string, init?: RequestInit): Promise<Reply> {
  const response = await fetch(`${base}${route}`, init);
  const text = await response.text();
  return {
    status: response.status,
    data: text.length === 0 ? null : JSON.parse(text),
    headers: response.headers,
  };
}

function post(route: string): Promise<Reply> {
  return call(route, { method: "POST" });
}

test("GET /api/jobs reports a stopped scheduler with no history", async () => {
  const { status, data } = await call("/api/jobs");

  assert.equal(status, 200);
  assert.equal(data.running, false);
  assert.deepEqual(data.jobs.map((job: any) => job.id), ["alpha", "beta"]);
  for (const job of data.jobs) {
    assert.equal(job.nextDue, null);
    assert.equal(job.running, false);
    assert.equal(job.lastRun, null);
    assert.equal(job.schedule.kind, "interval");
  }
});

test("start schedules both jobs; stop clears the timers", async () => {
  const started = await post("/api/jobs/start");
  assert.equal(started.status, 200);
  assert.equal(started.data.running, true);
  assert.equal(timers.size, 2);
  for (const job of started.data.jobs) assert.equal(typeof job.nextDue, "string");

  // Starting twice is idempotent, not a second set of timers.
  const again = await post("/api/jobs/start");
  assert.equal(again.status, 200);
  assert.equal(timers.size, 2);

  const stopped = await post("/api/jobs/stop");
  assert.equal(stopped.status, 200);
  assert.equal(stopped.data.running, false);
  assert.equal(timers.size, 0);
  for (const job of stopped.data.jobs) assert.equal(job.nextDue, null);
});

test("POST /api/jobs/:id/run writes a run and returns it", async () => {
  const ok = await post("/api/jobs/alpha/run");
  assert.equal(ok.status, 200);
  assert.equal(ok.data.run.jobId, "alpha");
  assert.equal(ok.data.run.status, "ok");
  assert.deepEqual(ok.data.run.summary, { touched: true });
  assert.equal(typeof ok.data.run.durationMs, "number");

  const failed = await post("/api/jobs/beta/run");
  assert.equal(failed.status, 200);
  assert.equal(failed.data.run.status, "failed");
  assert.equal(failed.data.run.error, "beta failed");
});

test("GET /api/jobs/runs filters and bounds the history", async () => {
  const all = await call("/api/jobs/runs");
  assert.equal(all.status, 200);
  assert.equal(all.data.runs.length, 2);
  assert.equal(all.data.runs[0].jobId, "beta", "newest first");

  const alpha = await call("/api/jobs/runs?jobId=alpha");
  assert.equal(alpha.status, 200);
  assert.deepEqual(alpha.data.runs.map((run: any) => run.jobId), ["alpha"]);

  const one = await call("/api/jobs/runs?limit=1");
  assert.equal(one.data.runs.length, 1);

  const bad = await call("/api/jobs/runs?limit=0");
  assert.equal(bad.status, 400);
});

test("the jobs list carries the last run and the next due time", async () => {
  await post("/api/jobs/start");
  const { data } = await call("/api/jobs");
  const alpha = data.jobs.find((job: any) => job.id === "alpha");
  assert.equal(alpha.lastRun.status, "ok");
  assert.equal(typeof alpha.nextDue, "string");
  await post("/api/jobs/stop");
});

test("an unknown job is a 404 and a wrong method is a 405", async () => {
  const missing = await post("/api/jobs/missing/run");
  assert.equal(missing.status, 404);
  assert.match(missing.data.error.message, /not registered/);

  const wrongMethod = await call("/api/jobs/alpha/run");
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get("allow"), "POST");

  const notJobs = await call("/api/jobs/unknown");
  assert.equal(notJobs.status, 404);
  assert.match(notJobs.data.error.message, /not found/);
});

test("the default wiring has the shipped jobs and their cadences", () => {
  const scheduler = createJobsDeps({
    file: path.join(root, "defaults.json"),
    emit: () => undefined,
    setTimer: () => 1,
    clearTimer: () => undefined,
  }).scheduler;

  assert.deepEqual(scheduler.list().map((job) => job.id), [...DEFAULT_JOB_IDS]);
  assert.deepEqual(
    scheduler.list().map((job) => job.schedule.everyMs),
    [
      24 * 60 * 60_000,
      15 * 60_000,
      5 * 60_000,
      15 * 60_000,
      60_000,
      30_000,
      60 * 60_000,
      null,
      60_000,
      null,
      6 * 60 * 60_000,
      30 * 60_000,
    ],
  );
  const retention = scheduler.list().find((job) => job.id === "events-retention");
  assert.equal(retention?.schedule.kind, "cron");
  assert.equal(retention?.schedule.cron, "0 4 * * 0");
});
