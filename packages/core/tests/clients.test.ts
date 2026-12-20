import { test } from "node:test";
import assert from "node:assert/strict";

import {
  checkClient,
  ClientError,
  clientItem,
  CLIENT_STATES,
  isClientState,
  isTerminalState,
  MemoryClient,
  type AddRequest,
  type AddResult,
  type ClientItem,
  type DownloadClient,
} from "../src/clients/index.js";

test("MemoryClient satisfies the download-client contract", async () => {
  const violations = await checkClient(new MemoryClient({ id: "memory" }));
  assert.deepEqual(violations, []);
});

test("checkClient reports the violations a broken adapter would ship", async () => {
  class BrokenClient implements DownloadClient {
    readonly id = "broken";
    readonly protocol = "torrent" as const;
    private readonly items = new Map<string, ClientItem>();
    private sequence = 0;

    async test(): Promise<void> {}
    async list(): Promise<readonly ClientItem[]> {
      return [
        {
          ...clientItem({ id: "bad", name: "bad", state: "queued" }),
          state: "seeding" as never,
        },
      ];
    }
    async get(id: string): Promise<ClientItem | null> {
      return this.items.get(id) ?? clientItem({ id: "ghost", name: "ghost", state: "queued" });
    }
    async add(_request: AddRequest): Promise<AddResult> {
      this.sequence += 1;
      const id = `broken-${this.sequence}`;
      this.items.set(id, clientItem({ id, name: "broken", state: "queued" }));
      return { id, duplicate: false };
    }
    async remove(): Promise<void> {}
  }

  const violations = await checkClient(new BrokenClient());
  const checks = violations.map((violation) => violation.check);

  assert.ok(checks.includes("list[0]"), `expected a list violation, got ${checks.join(", ")}`);
  assert.ok(checks.includes("get-missing"), "a lookup must return null, not an item");
  assert.ok(checks.includes("add-duplicate"), "a duplicate add must not create a job");
});

test("clientItem refuses a sixth state and out-of-range progress", () => {
  assert.throws(
    () => clientItem({ id: "x", name: "x", state: "seeding" as never }),
    /state must be one of/,
  );
  assert.throws(
    () => clientItem({ id: "x", name: "x", state: "downloading", progress: 1.5 }),
    /between 0 and 1/,
  );
  assert.throws(() => clientItem({ id: "", name: "x", state: "queued" }), /id/);
});

test("the canonical vocabulary is closed and only finished and failed are terminal", () => {
  for (const state of CLIENT_STATES) assert.equal(isClientState(state), true);
  assert.equal(isClientState("seeding"), false);
  assert.equal(isTerminalState("finished"), true);
  assert.equal(isTerminalState("failed"), true);
  assert.equal(isTerminalState("downloading"), false);
  assert.equal(isTerminalState("paused"), false);
});

test("ClientError carries a kind and an optional retry hint", () => {
  const error = new ClientError("rate-limited", "slow down", { retryAfterMs: 5_000 });
  assert.equal(error.kind, "rate-limited");
  assert.equal(error.retryAfterMs, 5_000);
  assert.equal(ClientError.is(error), true);
  assert.equal(ClientError.is(new Error("plain")), false);
  assert.equal(new ClientError("auth", "no").retryAfterMs, null);
});

test("add is idempotent by link, remove is idempotent, and states move", async () => {
  const client = new MemoryClient({ id: "qbit" });
  const first = await client.add({ link: "magnet:?xt=urn:btih:abc" });
  const second = await client.add({ link: "magnet:?xt=urn:btih:abc" });

  assert.equal(second.id, first.id);
  assert.equal(second.duplicate, true);
  assert.equal((await client.get(first.id))?.state, "queued");

  client.advance(first.id, "downloading", { progress: 0.5 });
  assert.equal((await client.get(first.id))?.state, "downloading");
  assert.equal((await client.get(first.id))?.progress, 0.5);

  client.advance(first.id, "finished", { progress: 1 });
  assert.equal((await client.get(first.id))?.state, "finished");

  await client.remove(first.id);
  await client.remove(first.id);
  assert.equal(await client.get(first.id), null);
});

test("an injected failure is one-shot and surfaces as ClientError", async () => {
  const client = new MemoryClient();
  client.failWith("unavailable", "connection refused");

  await assert.rejects(
    () => client.list(),
    (error: unknown) => ClientError.is(error) && error.kind === "unavailable",
  );
  assert.deepEqual(await client.list(), []);
});
