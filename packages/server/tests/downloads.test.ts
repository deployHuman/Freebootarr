/**
 * The queue, the history and the attempt chain, over the real grab manager.
 *
 * `app.ts` belongs to another workstream, so the test mounts `handleDownloads`
 * the way the app will. The store is the manager's own `MemoryGrabStore`, and
 * the clients are `MemoryClient`: nothing here touches a network or waits on
 * real time.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import {
  GrabManager,
  MemoryClient,
  MemoryGrabStore,
  NOOP_LOGGER,
  type GrabRecord,
} from "@freebootarr/core";

import type { DownloadsDeps } from "../src/downloads.js";

const START = Date.parse("2026-12-04T12:00:00Z");
let now = START;

const store = new MemoryGrabStore();
const refusing = new MemoryClient({ id: "refusing" });
const accepting = new MemoryClient({ id: "accepting" });
refusing.failWith("unavailable", "connection refused");

const manager = new GrabManager({
  clients: [refusing, accepting],
  store,
  now: () => now,
  protocolOf: () => "torrent",
  categoryFor: () => "tv",
  logger: NOOP_LOGGER,
});

type DownloadsModule = typeof import("../src/downloads.js");
type HttpModule = typeof import("../src/http.js");

let downloads: DownloadsModule;
let httpModule: HttpModule;
let server: http.Server;
let base: string;

const deps: DownloadsDeps = { store, now: () => now };

before(async () => {
  downloads = await import("../src/downloads.js");
  httpModule = await import("../src/http.js");

  const createRouter = (): http.RequestListener => (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    void downloads
      .handleDownloads(request, response, url, url.pathname, request.method ?? "GET", deps)
      .then((handled) => {
        if (handled || response.headersSent) return;
        httpModule.send(response, 404, { error: { message: "not found" } });
      })
      .catch((error: unknown) => {
        if (response.headersSent) {
          response.destroy();
          return;
        }
        if (error instanceof httpModule.HttpError) {
          httpModule.send(response, error.status, { error: { message: error.message } });
          return;
        }
        httpModule.send(response, 500, { error: { message: "internal error" } });
      });
  };

  server = http.createServer(createRouter());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

interface Reply {
  status: number;
  data: any;
}

async function call(route: string, init?: RequestInit): Promise<Reply> {
  const response = await fetch(`${base}${route}`, init);
  const data = (await response.json());
  return { status: response.status, data };
}

let first: GrabRecord;
let second: GrabRecord;
// The client's own ids, proven at the point the client returned them: the
// record's field is nullable because a grab may never reach a client at all.
let firstItemId: string;
let secondItemId: string;

test("the queue lists what is in flight, oldest first, with an honest age", async () => {
  first = await manager.grab({
    releaseId: "rel-a",
    title: "First Release 1080p",
    link: "magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  });
  now += 1000;
  second = await manager.grab({
    releaseId: "rel-b",
    link: "magnet:?xt=urn:btih:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  });
  assert.ok(
    first.clientItemId !== null && second.clientItemId !== null,
    "the accepting client returned an item id for both grabs",
  );
  firstItemId = first.clientItemId;
  secondItemId = second.clientItemId;

  const { status, data } = await call("/api/downloads/queue");
  assert.equal(status, 200);
  assert.deepEqual(
    data.grabs.map((grab: { id: string }) => grab.id),
    [first.id, second.id],
    "a queue is oldest first",
  );

  const firstRow = data.grabs[0];
  assert.equal(firstRow.title, "First Release 1080p");
  assert.equal(firstRow.clientId, "accepting");
  assert.equal(
    firstRow.clientItemId,
    first.clientItemId,
    "the item id a poller needs is in the answer",
  );
  assert.equal(firstRow.attempts, 2, "the refusal and the acceptance are both counted");
  assert.equal(firstRow.state, "sent");
  assert.equal(firstRow.ageMs, 1000);
  assert.equal(data.grabs[1].ageMs, 0);
  assert.equal(data.counts.total, 2);
  assert.equal(data.counts.byState.sent, 2);
  assert.equal(typeof data.generatedAt, "string");

  // A queue row carries the count, not the chain: the chain belongs to detail.
  assert.equal("chain" in firstRow, false);
});

test("an unreachable client leaves its grab visible with the state it had", async () => {
  const before = await call("/api/downloads/queue");
  assert.equal(before.data.grabs[0].state, "sent");

  accepting.failWith("unavailable", "connection refused");
  now += 60 * 60 * 1000;
  await manager.observe();

  const after = await call("/api/downloads/queue");
  const stillThere = after.data.grabs.find((grab: { id: string }) => grab.id === first.id);
  assert.ok(stillThere, "an unreachable client must not make the grab disappear");
  assert.equal(stillThere.state, "sent", "no observation is not a removal");
  assert.equal(
    stillThere.lastSeenAt,
    before.data.grabs[0].lastSeenAt,
    "nothing was seen, so nothing moved",
  );
  assert.equal(
    stillThere.unseenForMs,
    now - first.createdAt,
    "the record says how long nothing has been seen, without inventing a state",
  );
});

test("history keeps the finished grab, its outcome and the whole attempt chain", async () => {
  accepting.advance(firstItemId, "finished", { progress: 1 });
  now += 60_000;
  await manager.observe();

  const queue = await call("/api/downloads/queue");
  assert.equal(
    queue.data.grabs.some((grab: { id: string }) => grab.id === first.id),
    false,
    "a finished grab is not in flight",
  );

  const { status, data } = await call("/api/downloads/history");
  assert.equal(status, 200);
  const row = data.grabs.find((grab: { id: string }) => grab.id === first.id);
  assert.ok(row);
  assert.equal(row.state, "finished");
  assert.equal(row.outcome, "finished");
  assert.equal(row.decisionId, null, "a grab record carries no decision id");
  assert.equal(row.title, "First Release 1080p", "history exposes the recorded title");
  assert.equal(typeof data.note, "string");

  assert.equal(row.chain.length, 2);
  assert.equal(row.chain[0].clientId, "refusing");
  assert.equal(row.chain[0].state, "abandoned", "the client refused, so nothing landed");
  assert.equal(row.chain[1].clientId, "accepting");
  assert.equal(row.chain[1].state, "resolved");
  assert.equal(row.chain[1].current, true);
  assert.ok(row.chain[1].waitedMs !== null);
});

test("a per-grab detail view shows the chain the history summarised", async () => {
  const { status, data } = await call(`/api/downloads/${first.id}`);
  assert.equal(status, 200);
  assert.equal(data.grab.id, first.id);
  assert.equal(data.grab.state, "finished");
  assert.equal(data.grab.title, "First Release 1080p");
  assert.equal(data.attemptsRecorded, 2);
  assert.deepEqual(
    data.chain.map((attempt: { clientId: string }) => attempt.clientId),
    ["refusing", "accepting"],
  );

  assert.equal((await call("/api/downloads/grab-does-not-exist")).status, 404);
});

test("history is newest first and excludes what is still in flight", async () => {
  accepting.advance(secondItemId, "failed");
  now += 60_000;
  await manager.observe();

  const queue = await call("/api/downloads/queue");
  assert.equal(queue.data.counts.total, 0);

  const { data } = await call("/api/downloads/history");
  assert.deepEqual(
    data.grabs.map((grab: { id: string }) => grab.id),
    [second.id, first.id],
    "newest first",
  );
  const failed = data.grabs[0];
  assert.equal(failed.state, "failed");
  assert.equal(failed.outcome, "client-failed", "the reason is the outcome, not just the state");
  assert.equal(failed.chain.length, 1);

  const limited = await call("/api/downloads/history?limit=1");
  assert.equal(limited.data.grabs.length, 1);
  assert.equal(limited.data.grabs[0].id, second.id, "the limit keeps the newest");
  assert.equal(limited.data.returned, 1);
  assert.equal(
    limited.data.counts.total,
    2,
    "counts describe the whole history, not the page",
  );
  assert.equal((await call("/api/downloads/history?limit=0")).status, 400);
});

test("the downloads routes are read-only and do not answer for their siblings", async () => {
  assert.equal((await call("/api/downloads/queue", { method: "POST", body: "{}" })).status, 405);
  assert.equal((await call("/api/downloads", { method: "DELETE" })).status, 404);
  assert.equal((await call("/api/downloads/nope/extra")).status, 404);
});
