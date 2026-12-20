import { test } from "node:test";
import assert from "node:assert/strict";

import type { DownloadState, GrabRecord, SendIntent } from "@freebootarr/core";
import { callJson, startE2eApp } from "./e2e-support.js";

const START = Date.parse("2026-12-05T12:00:00Z");

function grab(id: string, releaseId: string, age: number, state: DownloadState, intentId = ""): GrabRecord {
  return {
    id, releaseId, intentId, state, clientId: "fixture", clientItemId: null,
    attempts: intentId === "" ? 0 : 1, createdAt: START + age, lastSeenAt: START + age,
    endReason: null, decisionId: null,
  };
}

function intent(id: string, releaseId: string, age: number, owner?: string): SendIntent {
  return {
    id, releaseId, clientId: "fixture", link: "https://indexer.example.test/private.torrent",
    category: null, marker: `fixture-${id}`, expectedId: `item-${id}`,
    state: "resolved", createdAt: START + age, resolvedAt: START + age + 1,
    ...(owner === undefined ? {} : { grabId: owner }),
  };
}

function ids(attempts: readonly { intentId: string }[]): string[] {
  return attempts.map((attempt) => attempt.intentId);
}

test("SQLite downloads reads keep direct ownership, legacy fallback and bounded page work", async (t) => {
  const reads = {
    queue: 0,
    pages: [] as { limit: number | undefined; selected: number }[],
    chains: [] as string[],
    detail: [] as string[],
  };
  const app = await startE2eApp({
    setup: (core) => {
      class IndexedOnly extends core.SqlGrabStore {
        override async listGrabs(): Promise<readonly GrabRecord[]> {
          assert.fail("downloads must not load every grab through the ledger");
        }
        override async listIntents(): Promise<readonly SendIntent[]> {
          assert.fail("downloads must not load every send intent through the ledger");
        }
        override async listQueue() {
          reads.queue += 1;
          return super.listQueue();
        }
        override async listHistory(limit?: number) {
          const page = await super.listHistory(limit);
          reads.pages.push({ limit, selected: page.grabs.length });
          return page;
        }
        override async listSendChain(grab: GrabRecord) {
          reads.chains.push(grab.id);
          return super.listSendChain(grab);
        }
        override async getGrab(id: string) {
          reads.detail.push(id);
          return super.getGrab(id);
        }
      }
      return { downloads: { store: new IndexedOnly(), now: () => START + 400 } };
    },
  });
  t.after(() => app.close());
  const store = new app.core.SqlGrabStore();
  const defaultLimit = app.core.CONFIG.list.defaultLimit.default;
  for (const record of [
    grab("unrelated", "other", 10, "cleaned", "foreign"),
    grab("legacy", "shared", 100, "failed", "legacy-pointer"),
    grab("new-a", "shared", 200, "finished", "owned-a"),
    grab("new-z", "shared", 200, "finished", "owned-current"),
    grab("active-a", "shared", 300, "downloading"),
    grab("active-b", "queue-only", 300, "queued"),
  ]) {
    await store.saveGrab(record);
  }
  for (const attempt of [
    intent("foreign", "other", 20, "unrelated"),
    intent("legacy-window", "shared", 120),
    intent("legacy-pointer", "shared", 230),
    // Deliberately inside the old grab's window and tied by timestamp.
    intent("owned-previous", "shared", 110, "new-z"),
    intent("owned-current", "shared", 110, "new-z"),
    intent("owned-a", "shared", 90, "new-a"),
    intent("new-window", "shared", 260),
    // This cutoff is a grab the history page does not show.
    intent("after-queue-boundary", "shared", 330),
  ]) {
    await store.saveIntent(attempt);
  }

  const queue = await callJson(app, "/api/downloads/queue");
  assert.equal(queue.status, 200, JSON.stringify(queue.body));
  assert.deepEqual(queue.body.grabs.map((row: { id: string }) => row.id), ["active-a", "active-b"]);
  assert.equal(queue.body.counts.total, 2);
  assert.equal(queue.body.grabs[0].chain, undefined);
  assert.equal(reads.queue, 1);
  assert.deepEqual(reads.chains, [], "queue does not read any send chains");

  const limited = await callJson(app, "/api/downloads/history?limit=1");
  assert.equal(limited.status, 200, JSON.stringify(limited.body));
  assert.equal(limited.body.returned, 1);
  assert.equal(limited.body.counts.total, 4, "history counts cover all its terminal rows");
  assert.equal(limited.body.counts.byState.finished, 2);
  assert.equal(limited.body.counts.byState.downloading, 0);
  assert.equal(limited.body.grabs[0].id, "new-z", "newest first, then descending id on ties");
  assert.deepEqual(ids(limited.body.grabs[0].chain), ["owned-previous", "owned-current", "new-window"]);
  assert.equal(limited.body.grabs[0].chain[1].current, true);
  assert.deepEqual(reads.pages, [{ limit: 1, selected: 1 }]);
  assert.deepEqual(reads.chains.splice(0), ["new-z"], "only the page row is projected");

  const detail = await callJson(app, "/api/downloads/legacy");
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  assert.equal(detail.body.attemptsRecorded, 2);
  assert.deepEqual(ids(detail.body.chain), ["legacy-window", "legacy-pointer"]);
  assert.deepEqual(reads.detail, ["legacy"]);
  assert.deepEqual(reads.chains.splice(0), ["legacy"], "detail does not project any other attempts");
  assert.equal((await callJson(app, "/api/downloads/grab-not-found")).status, 404);
  assert.deepEqual(reads.chains, []);

  const full = await callJson(app, "/api/downloads/history");
  assert.equal(full.status, 200, JSON.stringify(full.body));
  assert.deepEqual(full.body.grabs.map((row: { id: string }) => row.id), ["new-z", "new-a", "legacy", "unrelated"]);
  assert.deepEqual(ids(full.body.grabs[1].chain), ["owned-a"], "equal-time grabs retain separate ownership");
  assert.deepEqual(full.body.counts, limited.body.counts);
  // An absent `limit` is the shared page default now, not "read the table".
  assert.deepEqual(reads.pages, [
    { limit: 1, selected: 1 },
    { limit: defaultLimit, selected: 4 },
  ]);
  assert.doesNotMatch(JSON.stringify(full.body), /example\.test|private\.torrent/);
});

test("history with no limit serves one default page, not the whole record", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  const store = new app.core.SqlGrabStore();
  const page = app.core.CONFIG.list.defaultLimit.default;
  const total = page + 1;
  for (let index = 0; index < total; index += 1) {
    await store.saveGrab(grab(`closed-${String(index)}`, `release-${String(index)}`, index, "cleaned"));
  }

  // Every closed grab used to come back with a three-way chain query each; an
  // absent `limit` is now the shared page size, with the counts still whole.
  const reply = await callJson(app, "/api/downloads/history");
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  assert.equal(reply.body.returned, page);
  assert.equal(reply.body.grabs.length, page);
  assert.equal(reply.body.counts.total, total, "the counts still describe all history");
  assert.equal(reply.body.grabs[0].id, `closed-${String(total - 1)}`, "the newest page, not the oldest");
});
