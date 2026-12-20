/**
 * The download poll, driven through the app.
 *
 * `jobs-acquisition.test.ts` proves the handler against a store and a fake
 * client. This spec proves the composition: the app's `/api/jobs/:id/run`
 * route reaches the wired scheduler, the scheduler's manager writes the same
 * store the queue reads, and a poll is visible as a state change through a
 * second route. It is the link that a unit test cannot cover, because the bug
 * it guards against is "the app built a different store".
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { createJobDefinitions, createJobsDeps } from "../src/jobs.js";
import { callJson, postJson, startE2eApp, type E2eApp } from "./e2e-support.js";

const START = Date.parse("2026-12-04T12:00:00Z");

let app: E2eApp;
let store: import("@freebootarr/core").GrabStore;
let client: import("@freebootarr/core").MemoryClient;

before(async () => {
  app = await startE2eApp({
    env: { FREEBOOTARR_CONTACT_URL: "" },
    setup: (core) => {
      store = new core.MemoryGrabStore();
      client = new core.MemoryClient({ id: "poll-client" });

      const acquisition = {
        store,
        clients: [client] as const,
        service: new core.ProviderService(),
        now: () => START,
      };

      return {
        downloads: { store, now: () => START },
        acquisition,
        jobs: createJobsDeps({
          jobs: createJobDefinitions(acquisition),
          clock: () => START,
        }),
      };
    },
  });
});

after(async () => {
  await app.close();
});

test("a grab sent through the manager is advanced by the poll route and read back", async () => {
  const manager = new app.core.GrabManager({
    clients: [client],
    store,
    now: () => START,
    protocolOf: () => "torrent",
  });
  const grab = await manager.grab({
    releaseId: "release-poll-1",
    link: "https://indexer.example.test/download/1.torrent",
  });
  assert.equal(grab.state, "sent");

  const queued = await callJson(app, "/api/downloads/queue");
  assert.equal(queued.status, 200);
  assert.ok(queued.body.grabs.some((item: any) => item.id === grab.id));

  // The client has moved the job on since the send; the poll must observe it.
  client.advance(grab.clientItemId ?? "", "downloading", { progress: 0.4 });

  const run = await postJson(app, "/api/jobs/download-poll/run", {});
  assert.equal(run.status, 200);
  assert.equal(run.body.run.status, "ok");
  assert.equal(run.body.run.summary.observed, 1);
  assert.equal(run.body.run.summary.reconciled, 0);

  const after = await callJson(app, "/api/downloads/queue");
  const item = after.body.grabs.find((entry: any) => entry.id === grab.id);
  assert.ok(item, "the grab is still in the queue after the poll");
  assert.equal(item.state, "downloading");
});

test("a second poll is idempotent — the state does not drift", async () => {
  const run = await postJson(app, "/api/jobs/download-poll/run", {});
  assert.equal(run.status, 200);
  assert.equal(run.body.run.status, "ok");
  assert.equal(run.body.run.summary.observed, 1);

  const after = await callJson(app, "/api/downloads/queue");
  const item = after.body.grabs.find((entry: any) => entry.state === "downloading");
  assert.ok(item);
  assert.equal(item.state, "downloading");
});

test("the jobs list reports the wired download poll", async () => {
  const listed = await callJson(app, "/api/jobs");
  assert.equal(listed.status, 200);
  const job = listed.body.jobs.find((entry: any) => entry.id === "download-poll");
  assert.ok(job, "download-poll is registered");
  assert.equal(job.schedule.everyMs, 30_000);
  assert.equal(job.running, false);
});
