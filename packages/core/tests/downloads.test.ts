import { test } from "node:test";
import assert from "node:assert/strict";

import { MemoryClient } from "../src/clients/memory.js";
import {
  ClientError,
  type AddRequest,
  type AddResult,
  type DownloadClient,
} from "../src/clients/types.js";
import type { DownloadProtocol } from "../src/domain.js";
import {
  ABSENT_OBSERVATION,
  DOWNLOAD_STATES,
  GrabManager,
  describeGrabEndReason,
  GrabManagerRuntime,
  MemoryGrabStore,
  TERMINAL_DOWNLOAD_STATES,
  UNREACHABLE_OBSERVATION,
  isTerminalDownloadState,
  markUnknownOutcome,
  retryDelayDays,
  shouldDeleteFiles,
  transition,
  type GrabManagerOptions,
  type GrabRecord,
} from "../src/downloads/index.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const START = 1_700_000_000_000;

function fakeClock(start = START) {
  let current = start;
  return {
    now: (): number => current,
    advance: (ms: number): void => {
      current += ms;
    },
  };
}

/** Counts only adds that the client actually accepted. */
class CountingClient extends MemoryClient {
  readonly adds: AddRequest[] = [];

  override async add(request: AddRequest): Promise<AddResult> {
    const result = await super.add(request);
    this.adds.push(request);
    return result;
  }
}

/** The job lands, then the answer is lost: the classic timeout. */
class LandingTimeoutClient extends CountingClient {
  override async add(request: AddRequest): Promise<AddResult> {
    await super.add(request);
    throw markUnknownOutcome(new ClientError("unavailable", "timed out after the job landed"));
  }
}

/** The request never reaches the client. */
class LostTimeoutClient extends CountingClient {
  override async add(): Promise<AddResult> {
    throw markUnknownOutcome(new ClientError("unavailable", "timed out before the job landed"));
  }
}

interface HarnessOptions extends Partial<Omit<GrabManagerOptions, "clients" | "store" | "now">> {
  protocol?: DownloadProtocol;
}

function harness(clients: readonly DownloadClient[], options: HarnessOptions = {}) {
  const { protocol = "torrent", ...rest } = options;
  const clock = fakeClock();
  const store = new MemoryGrabStore();
  const manager = new GrabManager({
    clients,
    store,
    now: clock.now,
    protocolOf: () => protocol,
    ...rest,
  });
  return { clock, store, manager };
}

const LINK_ONE = "magnet:?xt=urn:btih:aaaa1111bbbb2222&dn=one";

test("grab sends once, resolves the intent and returns a sent record", async () => {
  const client = new CountingClient({ id: "qbit", protocol: "torrent" });
  const { store, manager } = harness([client], { categoryFor: () => "movies" });

  const grab = await manager.grab({ releaseId: "r1", link: LINK_ONE });

  assert.equal(grab.state, "sent");
  assert.equal(grab.clientId, "qbit");
  assert.equal(grab.attempts, 1);
  assert.equal(grab.endReason, null);
  assert.ok(grab.clientItemId !== null);

  const intent = await store.getIntent(grab.intentId);
  assert.ok(intent !== null);
  assert.equal(intent.state, "resolved");
  assert.equal(intent.expectedId, grab.clientItemId);
  assert.equal(intent.category, "movies");
  assert.equal(intent.clientId, "qbit");

  assert.equal(client.adds.length, 1);
  assert.equal(client.adds[0]?.category, "movies");
  assert.deepEqual(client.adds[0]?.tags, [intent.marker]);
  assert.deepEqual(
    (await client.get(grab.clientItemId ?? ""))?.tags,
    [],
    "the correlation marker is removed once the client names the job",
  );
});

test("a request's implied category wins over the manager's own lookup", async () => {
  const client = new CountingClient({ id: "qbit", protocol: "torrent" });
  const { store, manager } = harness([client], { categoryFor: () => "fallback" });

  const grab = await manager.grab({ releaseId: "r1", link: LINK_ONE, category: "movies" });

  assert.equal(client.adds[0]?.category, "movies");
  const intent = await store.getIntent(grab.intentId);
  assert.equal(intent?.category, "movies", "the persisted intent names what was sent");
});

test("equal-priority clients rotate by the persisted send count", async () => {
  const a = new CountingClient({ id: "a", protocol: "torrent" });
  const b = new CountingClient({ id: "b", protocol: "torrent" });
  const { manager } = harness([a, b]);

  const first = await manager.grab({ releaseId: "r1", link: "magnet:?xt=urn:btih:1" });
  const second = await manager.grab({ releaseId: "r2", link: "magnet:?xt=urn:btih:2" });

  assert.equal(first.clientId, "a");
  assert.equal(second.clientId, "b");
});

test("a definite refusal fails over to the next client of the same protocol", async () => {
  const primary = new CountingClient({ id: "a", protocol: "torrent" });
  const secondary = new CountingClient({ id: "b", protocol: "torrent" });
  primary.failWith("auth", "bad credentials");
  const { store, manager } = harness([primary, secondary]);

  const grab = await manager.grab({ releaseId: "r1", link: LINK_ONE });

  assert.equal(grab.state, "sent");
  assert.equal(grab.clientId, "b");
  assert.equal(grab.attempts, 2);
  assert.equal(primary.adds.length, 0);
  assert.equal(secondary.adds.length, 1);

  const intents = await store.listIntents();
  assert.equal(intents.length, 2);
  assert.equal(intents[0]?.state, "abandoned");
  assert.equal(intents[0]?.clientId, "a");
  assert.equal(intents[0]?.grabId, grab.id);
  assert.equal(intents[1]?.state, "resolved");
  assert.equal(intents[1]?.clientId, "b");
  assert.equal(intents[1]?.grabId, grab.id);
});

test("a definite refusal retains the admission until the next attempt is durable", async () => {
  const first = new CountingClient({ id: "first" });
  const second = new CountingClient({ id: "second" });
  const external = new CountingClient({ id: "external" });
  first.failWith("auth");
  let notifyWaiting: () => void = () => undefined;
  let allowNext: () => void = () => undefined;
  const waiting = new Promise<void>((resolve) => { notifyWaiting = resolve; });
  const next = new Promise<void>((resolve) => { allowNext = resolve; });
  const { store, manager } = harness([first, second], {
    retrySpacingMs: 1,
    sleep: async () => {
      notifyWaiting();
      await next;
    },
  });
  const sent = manager.grab({ releaseId: "release", link: LINK_ONE, decisionId: 42 });
  try {
    await Promise.race([waiting, sent]);
    const [pending] = await store.listIntents();
    assert.ok(pending);
    assert.equal(pending.state, "pending");
    const another = new GrabManager({ store, clients: [external], protocolOf: () => "torrent" });
    const current = await another.grab({ releaseId: "release", link: LINK_ONE });
    assert.equal(current.id, pending.grabId);
    assert.equal(current.decisionId, 42);
    assert.equal(external.adds.length, 0);
  } finally {
    allowNext();
    await sent;
  }
  assert.equal((await sent).clientId, "second");
  assert.deepEqual((await store.listIntents()).map((intent) => intent.state), ["abandoned", "resolved"]);
});

test("a refused client rests and is skipped until its backoff expires", async () => {
  const a = new CountingClient({ id: "a", protocol: "torrent" });
  const b = new CountingClient({ id: "b", protocol: "torrent" });
  a.failWith("auth");
  const { clock, manager } = harness([a, b]);

  const first = await manager.grab({ releaseId: "r1", link: "magnet:?xt=urn:btih:1" });
  assert.equal(first.clientId, "b");

  // Even a preferred pick may not touch a resting client.
  const second = await manager.grab({
    releaseId: "r2",
    link: "magnet:?xt=urn:btih:2",
    preferredClientId: "a",
  });
  assert.equal(second.clientId, "b");
  assert.equal(a.adds.length, 0);

  clock.advance(MINUTE);
  const third = await manager.grab({
    releaseId: "r3",
    link: "magnet:?xt=urn:btih:3",
    preferredClientId: "a",
  });
  assert.equal(third.clientId, "a");
});

test("no failover across protocols: a usenet client never takes a torrent", async () => {
  const torrent = new CountingClient({ id: "t", protocol: "torrent" });
  const usenet = new CountingClient({ id: "u", protocol: "usenet" });
  torrent.failWith("rejected");
  const { manager } = harness([torrent, usenet], { protocol: "torrent" });

  const grab = await manager.grab({ releaseId: "r1", link: LINK_ONE });

  assert.equal(grab.state, "failed");
  assert.equal(grab.attempts, 1);
  assert.equal(grab.endReason, "send-refused:rejected");
  assert.equal(usenet.adds.length, 0);
});

test("failover stops at the attempt cap", async () => {
  const clients = ["a", "b", "c"].map((id) => {
    const client = new CountingClient({ id, protocol: "torrent" });
    client.failWith("auth");
    return client;
  });
  const { store, manager } = harness(clients, { attemptsPerGrab: 2 });

  const grab = await manager.grab({ releaseId: "r1", link: LINK_ONE });

  assert.equal(grab.state, "failed");
  assert.equal(grab.attempts, 2);
  assert.equal(grab.endReason, "send-refused:auth");
  assert.equal(clients[0]?.adds.length, 0);
  assert.equal(clients[1]?.adds.length, 0);
  assert.equal(clients[2]?.adds.length, 0);
  assert.equal((await store.listIntents()).length, 2);
  assert.equal((await manager.active()).length, 0);
});

test("failover can be switched off", async () => {
  const a = new CountingClient({ id: "a", protocol: "torrent" });
  const b = new CountingClient({ id: "b", protocol: "torrent" });
  a.failWith("auth");
  const { manager } = harness([a, b], { failover: false });

  const grab = await manager.grab({ releaseId: "r1", link: LINK_ONE });

  assert.equal(grab.state, "failed");
  assert.equal(grab.attempts, 1);
  assert.equal(b.adds.length, 0);
});

test("a timeout leaves the intent pending, and reconcile adopts the job instead of resending", async () => {
  const client = new LandingTimeoutClient({ id: "sab", protocol: "torrent" });
  const { clock, store, manager } = harness([client]);

  const grab = await manager.grab({ releaseId: "r1", link: LINK_ONE });

  assert.equal(grab.state, "sent");
  assert.equal(grab.clientItemId, null);
  assert.equal(client.adds.length, 1);

  const [intent] = await store.listIntents();
  assert.ok(intent !== undefined);
  assert.equal(intent.state, "pending");

  // Inside the grace window reconcile must not look yet.
  assert.deepEqual(await manager.reconcile(clock.now() + 5 * MINUTE), []);
  assert.equal((await store.getIntent(intent.id))?.state, "pending");

  const outcomes = await manager.reconcile(clock.now() + 10 * MINUTE);

  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0]?.outcome, "adopted");
  assert.equal(client.adds.length, 1, "reconcile must not send a second add");

  const jobs = await client.list();
  assert.equal(jobs.length, 1);
  const resolved = await store.getIntent(intent.id);
  assert.equal(resolved?.state, "resolved");
  assert.equal(resolved?.expectedId, jobs[0]?.id);

  const stored = await store.getGrab(grab.id);
  assert.equal(stored?.state, "sent");
  assert.equal(stored?.clientItemId, jobs[0]?.id);
});

test("reconcile abandons an intent that never arrived without turning the release down", async () => {
  const client = new LostTimeoutClient({ id: "lost", protocol: "torrent" });
  const { clock, store, manager } = harness([client]);

  const grab = await manager.grab({ releaseId: "r1", link: LINK_ONE });
  assert.equal(grab.state, "sent");

  const outcomes = await manager.reconcile(clock.now() + 10 * MINUTE);

  assert.equal(outcomes[0]?.outcome, "abandoned");
  assert.equal((await store.getIntent(grab.intentId))?.state, "abandoned");
  const stored = await store.getGrab(grab.id);
  assert.equal(stored?.state, "failed");
  assert.equal(stored?.endReason, "never-arrived");
  assert.equal(client.adds.length, 0);

  // Turned down would return "turned-down" here; a retry is allowed instead.
  const retry = await manager.grab({ releaseId: "r1", link: LINK_ONE });
  assert.equal(retry.state, "sent");
  assert.notEqual(retry.id, grab.id);
});

test("reconcile leaves a pending intent alone while the client cannot answer", async () => {
  const client = new LandingTimeoutClient({ id: "sab", protocol: "torrent" });
  const { clock, store, manager } = harness([client]);

  const grab = await manager.grab({ releaseId: "r1", link: LINK_ONE });
  const [intent] = await store.listIntents();
  assert.ok(intent !== undefined);

  client.failWith("unavailable");
  const outcomes = await manager.reconcile(clock.now() + 10 * MINUTE);

  assert.equal(outcomes[0]?.outcome, "unreachable");
  assert.equal((await store.getIntent(intent.id))?.state, "pending");
  assert.equal((await store.getGrab(grab.id))?.state, "sent");
});

test("a client disappearing from configuration does not prove a pending send was absent", async () => {
  const client = new LandingTimeoutClient({ id: "removed", protocol: "torrent" });
  const { clock, store, manager } = harness([client]);
  const grab = await manager.grab({ releaseId: "r1", link: LINK_ONE });
  const remaining = new CountingClient({ id: "remaining" });
  clock.advance(10 * MINUTE);
  const poll = new GrabManager({ store, clients: [remaining], protocolOf: () => "torrent", now: clock.now });

  const [outcome] = await poll.reconcile();
  assert.equal(outcome?.outcome, "unreachable");
  assert.equal(outcome?.grabId, grab.id);
  assert.equal((await store.getIntent(grab.intentId))?.state, "pending");
  assert.equal((await poll.grab({ releaseId: "r1", link: LINK_ONE })).id, grab.id);
  assert.equal(remaining.adds.length, 0);
});

test("one absent read is not a removal; a confirmed streak is", async () => {
  const client = new CountingClient({ id: "qbit", protocol: "torrent" });
  const { store, clock, manager } = harness([client]);

  const grab = await manager.grab({ releaseId: "r1", link: LINK_ONE });
  assert.ok(grab.clientItemId !== null);
  // One poll records the job as seen; "never seen" is a different wording.
  assert.equal((await manager.observe())[0]?.grab.state, "queued");
  await client.remove(grab.clientItemId);

  // A client restart looks exactly like this. It must not read as a deletion.
  const first = await manager.observe();
  assert.notEqual(first[0]?.grab.state, "vanished");
  assert.equal(first[0]?.reason, "client-unreachable");

  clock.advance(11 * MINUTE);
  await manager.observe();
  const confirmed = await manager.observe();

  assert.equal(confirmed[0]?.grab.state, "vanished");
  assert.equal(confirmed[0]?.reason, "removed");
  assert.equal(confirmed[0]?.grab.endReason, "removed");
  assert.equal((await manager.active()).length, 0);

  // No terminal state deletes the record.
  assert.equal((await store.getGrab(grab.id))?.state, "vanished");
  assert.deepEqual(await manager.observe(), []);
});

test("a paused download does not accrue toward the stall window", async () => {
  const client = new CountingClient({ id: "qbit", protocol: "torrent" });
  const { clock, manager } = harness([client]);

  const grab = await manager.grab({ releaseId: "r1", link: LINK_ONE });
  const id = grab.clientItemId;
  assert.ok(id !== null);
  client.advance(id, "downloading", { progress: 0.2 });
  await manager.observe();

  // Three days paused, then resumed: nothing about that is a stall.
  client.advance(id, "paused", { progress: 0.2 });
  clock.advance(72 * HOUR);
  await manager.observe();

  client.advance(id, "downloading", { progress: 0.3 });
  const resumed = await manager.observe();

  assert.equal(resumed[0]?.grab.state, "downloading");
  assert.equal(resumed[0]?.reason, null);
});

test("a stall-derived failure keeps its files", () => {
  // The client reported nothing wrong; the swarm did.
  assert.equal(
    shouldDeleteFiles({
      state: "failed",
      seedingGoalMet: true,
      libraryLinked: false,
      failedByClient: false,
      endReason: "stalled-too-long",
    }),
    false,
  );
  assert.equal(
    shouldDeleteFiles({
      state: "failed",
      seedingGoalMet: true,
      libraryLinked: false,
      failedByClient: true,
    }),
    false,
  );
});

test("an adapter that marks the add as possibly landed prevents failover", async () => {
  class LandedClient extends CountingClient {
    override async add(): Promise<never> {
      throw new ClientError("unavailable", "timed out after the request left", {
        mayHaveLanded: true,
      });
    }
  }

  const landed = new LandedClient({ id: "landed", protocol: "torrent" });
  const other = new CountingClient({ id: "other", protocol: "torrent" });
  const { manager } = harness([landed, other]);

  const grab = await manager.grab({ releaseId: "r1", link: LINK_ONE });

  assert.equal(grab.clientId, "landed");
  assert.equal(grab.state, "sent");
  assert.equal(other.adds.length, 0, "an unknown outcome must not be sent to a second client");
});

test("reconcile removes the marker it matched, and an observer clears one left on a live grab", async () => {
  const landing = new LandingTimeoutClient({ id: "qbit", protocol: "torrent" });
  const { clock, manager } = harness([landing]);

  await manager.grab({ releaseId: "r1", link: "https://tracker.invalid/a.torrent" });
  assert.ok((await landing.list())[0]?.tags.some((tag) => tag.startsWith("freebootarr-")));

  await manager.reconcile(clock.now() + 11 * MINUTE);
  assert.deepEqual((await landing.list())[0]?.tags, []);

  const live = new CountingClient({ id: "live", protocol: "torrent" });
  const second = harness([live]);
  const grab = await second.manager.grab({ releaseId: "r2", link: LINK_ONE });
  const intent = await second.store.getIntent(grab.intentId);
  assert.ok(intent !== null);
  live.advance(grab.clientItemId ?? "", "downloading", { progress: 0.2, tags: [intent.marker] });

  await second.manager.observe(second.clock.now());
  assert.deepEqual((await live.get(grab.clientItemId ?? ""))?.tags, []);
});

test("a URL add is found again through the tag the manager planted", async () => {
  class TaggingClient extends CountingClient {
    override async list() {
      const items = await super.list();
      return items.map((item) => ({ ...item, tags: [`freebootarr-${item.id}`] }));
    }
  }

  const client = new TaggingClient({ id: "qbit", protocol: "torrent" });
  const { clock, manager } = harness([client]);

  await manager.grab({ releaseId: "r1", link: "https://tracker.invalid/a.torrent" });
  await manager.reconcile(clock.now() + 11 * MINUTE);

  assert.equal((await manager.active()).length, 1);
  assert.notEqual((await manager.active())[0]?.state, "failed");
});

test("an unreachable client is not an observation and the stall clock pauses", async () => {
  const client = new CountingClient({ id: "qbit", protocol: "torrent" });
  const { clock, manager } = harness([client]);

  const grab = await manager.grab({ releaseId: "r1", link: LINK_ONE });
  assert.ok(grab.clientItemId !== null);
  client.advance(grab.clientItemId, "downloading", { progress: 0.4 });

  const first = await manager.observe();
  assert.equal(first[0]?.grab.state, "downloading");

  client.failWith("unavailable", "connection refused");
  clock.advance(8 * HOUR);
  const offline = await manager.observe();
  assert.equal(offline[0]?.grab.state, "downloading");
  assert.equal(offline[0]?.reason, "client-unreachable");

  // The eight hours were asleep; only one quiet minute counts.
  clock.advance(MINUTE);
  const resumed = await manager.observe();
  assert.equal(resumed[0]?.grab.state, "downloading");
  assert.equal(resumed[0]?.reason, null);

  clock.advance(6 * HOUR);
  const stalled = await manager.observe();
  assert.equal(stalled[0]?.grab.state, "stalled");
});

test("a stall becomes a stall, then acts, then fails", async () => {
  const client = new CountingClient({ id: "qbit", protocol: "torrent" });
  const { clock, store, manager } = harness([client]);

  const grab = await manager.grab({ releaseId: "r1", link: LINK_ONE });
  assert.ok(grab.clientItemId !== null);
  client.advance(grab.clientItemId, "downloading", { progress: 0.2 });
  assert.equal((await manager.observe())[0]?.grab.state, "downloading");

  clock.advance(6 * HOUR + 1);
  const stalled = await manager.observe();
  assert.equal(stalled[0]?.grab.state, "stalled");
  assert.equal(stalled[0]?.reason, "no-progress");
  assert.equal((await manager.active()).length, 1);

  clock.advance(10 * HOUR);
  assert.equal((await manager.observe())[0]?.grab.state, "stalled");

  clock.advance(8 * HOUR);
  const failed = await manager.observe();
  assert.equal(failed[0]?.grab.state, "failed");
  assert.equal(failed[0]?.reason, "stalled-too-long");

  const stored = await store.getGrab(grab.id);
  assert.equal(stored?.state, "failed");
  assert.equal(stored?.endReason, "stalled-too-long");
  assert.equal((await manager.active()).length, 0);
});

test("retryDelayDays waits 1, 2, 4 then 7 days", () => {
  assert.equal(retryDelayDays(1), 1);
  assert.equal(retryDelayDays(2), 2);
  assert.equal(retryDelayDays(3), 4);
  assert.equal(retryDelayDays(4), 7);
  assert.equal(retryDelayDays(9), 7);
  assert.equal(retryDelayDays(0), 1);
});

test("a stall never turns the release down; its next send waits out the streak", async () => {
  const client = new CountingClient({ id: "qbit", protocol: "torrent" });
  const { clock, manager } = harness([client]);

  const grab = await manager.grab({ releaseId: "r1", link: LINK_ONE });
  assert.ok(grab.clientItemId !== null);
  client.advance(grab.clientItemId, "downloading", { progress: 0.2 });
  await manager.observe();
  clock.advance(6 * HOUR + 1);
  await manager.observe();
  clock.advance(18 * HOUR);
  assert.equal((await manager.observe())[0]?.grab.state, "failed");

  assert.equal(manager.stallStreakFor("r1"), 1);
  const retryAt = manager.nextSendAt("r1");
  assert.equal(retryAt, clock.now() + DAY);

  const early = await manager.grab({ releaseId: "r1", link: LINK_ONE });
  assert.equal(early.state, "paused");
  assert.equal(early.endReason, "retry-wait");
  assert.equal(client.adds.length, 1, "a waiting release must not be resent");

  clock.advance(DAY);
  const retry = await manager.grab({ releaseId: "r1", link: LINK_ONE });
  assert.equal(retry.state, "sent");
  assert.equal(client.adds.length, 2);
});

test("rebuilt managers refresh their client and policy without forgetting progress or cooldown", async () => {
  const runtime = new GrabManagerRuntime();
  const original = new CountingClient({ id: "qbit" });
  const { store, clock, manager } = harness([original], {
    runtime,
    stallPolicy: { stallAfterMs: HOUR, failAfterMs: 2 * HOUR },
  });
  const releaseId = "refreshed-download";
  const grab = await manager.grab({ releaseId, link: LINK_ONE });
  const itemId = grab.clientItemId;
  assert.ok(itemId !== null);
  original.advance(itemId, "downloading", { progress: 0.2 });
  assert.equal((await manager.observe())[0]?.grab.state, "downloading");

  // Stale adapters now report a deliberate pause. The replacement still sees
  // the job downloading, with exactly the same progress as the last read.
  original.advance(itemId, "paused");
  const refreshed = new CountingClient({ id: original.id });
  refreshed.seed({ id: itemId, name: "current job", state: "downloading", progress: 0.2 });
  const common = { clients: [refreshed], store, runtime, now: clock.now, protocolOf: () => "torrent" as const };
  const observer = new GrabManager({
    ...common,
    stallPolicy: { stallAfterMs: MINUTE, failAfterMs: 2 * MINUTE },
  });
  clock.advance(MINUTE + 1);
  assert.equal((await observer.observe())[0]?.grab.state, "stalled");
  clock.advance(MINUTE);
  assert.equal((await observer.observe())[0]?.grab.endReason, "stalled-too-long");

  const sender = new GrabManager(common);
  assert.equal(sender.nextSendAt(releaseId), clock.now() + DAY);
  const early = await sender.grab({ releaseId, link: LINK_ONE });
  assert.equal(early.endReason, "retry-wait");
  assert.equal(refreshed.adds.length, 0, "a fresh sending manager sees the poller's cooldown");
});

test("a finish clears the stall streak", async () => {
  const client = new CountingClient({ id: "qbit", protocol: "torrent" });
  const { clock, manager } = harness([client]);

  const grab = await manager.grab({ releaseId: "r1", link: LINK_ONE });
  assert.ok(grab.clientItemId !== null);
  client.advance(grab.clientItemId, "downloading", { progress: 0.2 });
  await manager.observe();
  clock.advance(6 * HOUR + 1);
  await manager.observe();
  clock.advance(18 * HOUR);
  await manager.observe();
  assert.equal(manager.stallStreakFor("r1"), 1);

  clock.advance(DAY);
  const retry = await manager.grab({ releaseId: "r1", link: LINK_ONE });
  assert.equal(retry.state, "sent");
  assert.ok(retry.clientItemId !== null);

  client.advance(retry.clientItemId, "finished");
  const finished = await manager.observe();
  assert.equal(finished[0]?.grab.state, "finished");
  assert.equal(manager.stallStreakFor("r1"), 0);
  assert.equal(manager.nextSendAt("r1"), null);
});

test("no client of the protocol is a decision for a person, not a blind retry", async () => {
  const usenet = new CountingClient({ id: "u", protocol: "usenet" });
  const { store, manager } = harness([usenet], { protocol: "torrent" });

  const grab = await manager.grab({ releaseId: "r1", link: LINK_ONE });

  assert.equal(grab.state, "paused");
  assert.equal(grab.endReason, "needs-a-decision");
  assert.equal(grab.clientId, "");
  assert.equal(grab.intentId, "");
  assert.equal(usenet.adds.length, 0);
  assert.equal((await store.listIntents()).length, 0);
});

test("releaseFailed turns a release down exactly once", async () => {
  const client = new CountingClient({ id: "qbit", protocol: "torrent" });
  const { manager } = harness([client]);

  assert.deepEqual(await manager.releaseFailed("r1"), { turnedDown: true });
  assert.deepEqual(await manager.releaseFailed("r1"), { turnedDown: false });

  const grab = await manager.grab({ releaseId: "r1", link: "not-a-link" });
  assert.equal(grab.state, "failed");
  assert.equal(grab.endReason, "turned-down");
  assert.equal(client.adds.length, 0);
});

test("shouldDeleteFiles vetoes every guard", () => {
  const deletable = {
    state: "failed" as const,
    seedingGoalMet: false,
    libraryLinked: false,
    failedByClient: false,
  };

  assert.equal(shouldDeleteFiles(deletable), true);
  assert.equal(shouldDeleteFiles({ ...deletable, libraryLinked: true }), false);
  assert.equal(shouldDeleteFiles({ ...deletable, failedByClient: true }), false);
  assert.equal(shouldDeleteFiles({ ...deletable, state: "stalled" }), false);
  assert.equal(shouldDeleteFiles({ ...deletable, state: "vanished" }), false);
  assert.equal(shouldDeleteFiles({ ...deletable, state: "cleaned" }), false);
  assert.equal(
    shouldDeleteFiles({ ...deletable, state: "finished", seedingGoalMet: false }),
    false,
  );
  assert.equal(
    shouldDeleteFiles({ ...deletable, state: "finished", seedingGoalMet: true }),
    true,
  );
});

test("the state machine holds on an unreachable client and needs a second sample to fail", () => {
  const policy = { stallAfterMs: 6 * HOUR, failAfterMs: 24 * HOUR };

  assert.deepEqual(transition("downloading", UNREACHABLE_OBSERVATION, policy, 100 * HOUR), {
    next: "downloading",
    reason: "client-unreachable",
  });
  assert.deepEqual(transition("stalled", UNREACHABLE_OBSERVATION, policy, 100 * HOUR), {
    next: "stalled",
    reason: "client-unreachable",
  });
  assert.deepEqual(transition("sent", ABSENT_OBSERVATION, policy, 0), {
    next: "vanished",
    reason: "never-seen",
  });
  assert.deepEqual(transition("downloading", ABSENT_OBSERVATION, policy, 0), {
    next: "vanished",
    reason: "removed",
  });
  assert.deepEqual(
    transition("downloading", { present: true, state: "failed", progress: 1 }, policy, 0),
    { next: "failed", reason: "client-failed" },
  );
  assert.deepEqual(
    transition("downloading", { present: true, state: "finished", progress: 1 }, policy, 0),
    { next: "finished", reason: "finished" },
  );
  assert.deepEqual(
    transition("downloading", { present: true, state: "paused", progress: 0.1 }, policy, 0),
    { next: "paused", reason: "paused" },
  );
  assert.deepEqual(
    transition("downloading", { present: true, state: "downloading", progress: 0.1 }, policy, HOUR),
    { next: "downloading", reason: null },
  );
  assert.deepEqual(
    transition("downloading", { present: true, state: "downloading", progress: 0.1 }, policy, 6 * HOUR),
    { next: "stalled", reason: "no-progress" },
  );
  // One late sample may stall, never fail.
  assert.deepEqual(
    transition("downloading", { present: true, state: "downloading", progress: 0.1 }, policy, 30 * HOUR),
    { next: "stalled", reason: "no-progress" },
  );
  assert.deepEqual(
    transition("stalled", { present: true, state: "downloading", progress: 0.1 }, policy, 23 * HOUR),
    { next: "stalled", reason: "no-progress" },
  );
  assert.deepEqual(
    transition("stalled", { present: true, state: "downloading", progress: 0.1 }, policy, 24 * HOUR),
    { next: "failed", reason: "stalled-too-long" },
  );
  assert.deepEqual(
    transition("stalled", { present: true, state: "downloading", progress: 0.2 }, policy, 0),
    { next: "downloading", reason: "progress-resumed" },
  );
  // Unknown progress cannot prove a stall.
  assert.deepEqual(
    transition("downloading", { present: true, state: "downloading", progress: null }, policy, 30 * HOUR),
    { next: "downloading", reason: null },
  );
  assert.deepEqual(
    transition("failed", { present: true, state: "downloading", progress: 1 }, policy, 0),
    { next: "failed", reason: null },
  );
});

test("no terminal state removes the record", async () => {
  const client = new CountingClient({ id: "qbit", protocol: "torrent" });
  const { store, clock, manager } = harness([client]);

  const vanishedGrab = await manager.grab({ releaseId: "r1", link: LINK_ONE });
  assert.ok(vanishedGrab.clientItemId !== null);
  await manager.observe();
  await client.remove(vanishedGrab.clientItemId);
  // Removal is only believed after a streak that spans the grace window.
  for (const minutes of [11, 12, 13]) {
    clock.advance(minutes * MINUTE);
    await manager.observe();
  }

  const lost = new LostTimeoutClient({ id: "lost", protocol: "torrent" });
  const second = harness([lost]);
  const failedGrab = await second.manager.grab({ releaseId: "r2", link: LINK_ONE });
  await second.manager.reconcile(second.clock.now() + 10 * MINUTE);

  const grabs = await store.listGrabs();
  assert.equal(grabs.length, 1);
  assert.equal(grabs[0]?.id, vanishedGrab.id);
  assert.equal(grabs[0]?.state, "vanished");

  const otherGrabs = await second.store.listGrabs();
  assert.equal(otherGrabs.length, 1);
  assert.equal(otherGrabs[0]?.id, failedGrab.id);
  assert.equal(otherGrabs[0]?.state, "failed");
  assert.ok(await second.store.getGrab(failedGrab.id));
});

test("a grab records the decision that approved it, and observe keeps it", async () => {
  const client = new CountingClient({ id: "qbit", protocol: "torrent" });
  const { store, clock, manager } = harness([client]);

  const grab = await manager.grab({ releaseId: "r1", link: LINK_ONE, decisionId: 41 });
  assert.equal(grab.decisionId, 41);
  assert.equal((await store.getGrab(grab.id))?.decisionId, 41, "the memory store round-trips it");

  clock.advance(MINUTE);
  await manager.observe();
  assert.equal((await store.getGrab(grab.id))?.decisionId, 41, "an observation keeps the link");

  const itemId = grab.clientItemId;
  assert.ok(itemId !== null, "the grab records the client item id");
  client.advance(itemId, "finished", { progress: 1 });
  clock.advance(MINUTE);
  await manager.observe();
  const finished = await store.getGrab(grab.id);
  assert.equal(finished?.state, "finished");
  assert.equal(finished?.decisionId, 41, "a transition keeps the link");
});

test("a grab without a decision is null, and a null decision stays null", async () => {
  const client = new CountingClient({ id: "qbit", protocol: "torrent" });
  const { store, manager } = harness([client]);

  const absent = await manager.grab({ releaseId: "r1", link: LINK_ONE });
  assert.equal(absent.decisionId, null);
  assert.equal((await store.getGrab(absent.id))?.decisionId, null);

  const explicit = await manager.grab({ releaseId: "r2", link: LINK_ONE, decisionId: null });
  assert.equal(explicit.decisionId, null);
  assert.equal((await store.getGrab(explicit.id))?.decisionId, null);
});

test("reconcile adoption keeps the decision link written before the send", async () => {
  const client = new LandingTimeoutClient({ id: "sab", protocol: "torrent" });
  const { clock, store, manager } = harness([client]);

  const grab = await manager.grab({ releaseId: "r1", link: LINK_ONE, decisionId: 7 });
  assert.equal(grab.decisionId, 7);

  const outcomes = await manager.reconcile(clock.now() + 10 * MINUTE);
  assert.equal(outcomes[0]?.outcome, "adopted");

  const adopted = await store.getGrab(grab.id);
  assert.equal(adopted?.clientItemId !== null, true, "the job was adopted");
  assert.equal(adopted?.decisionId, 7, "adoption builds on the existing record");
});

function record(id: string, state: GrabRecord["state"]): GrabRecord {
  return {
    id,
    releaseId: `release-${id}`,
    intentId: "",
    clientId: "",
    clientItemId: null,
    state,
    attempts: 0,
    lastSeenAt: START,
    createdAt: START,
    endReason: null,
    decisionId: null,
  };
}

test("listActive is exactly the non-terminal set", async () => {
  const store = new MemoryGrabStore();
  for (const state of DOWNLOAD_STATES) await store.saveGrab(record(`grab-${state}`, state));

  const active = await store.listActive();
  assert.deepEqual(
    active.map((grab) => grab.state).sort(),
    DOWNLOAD_STATES.filter((state) => !isTerminalDownloadState(state)).sort(),
  );
  assert.deepEqual(
    active.map((grab) => grab.id).sort(),
    (await store.listGrabs())
      .filter((grab) => !isTerminalDownloadState(grab.state))
      .map((grab) => grab.id)
      .sort(),
  );
  for (const state of TERMINAL_DOWNLOAD_STATES) {
    assert.equal(active.some((grab) => grab.state === state), false, `${state} is not active`);
  }
});

test("the poller reads the active set instead of the whole ledger", async () => {
  class ActiveOnlyStore extends MemoryGrabStore {
    activeReads = 0;

    override async listGrabs(): Promise<readonly GrabRecord[]> {
      return assert.fail("observe must read the active set, not every grab ever recorded");
    }

    override async listActive(): Promise<readonly GrabRecord[]> {
      this.activeReads += 1;
      return super.listActive();
    }
  }

  const client = new CountingClient({ id: "qbit", protocol: "torrent" });
  const store = new ActiveOnlyStore();
  const manager = new GrabManager({
    clients: [client],
    store,
    now: () => START,
    protocolOf: () => "torrent",
  });

  const grab = await manager.grab({ releaseId: "r1", link: LINK_ONE });
  assert.ok(grab.clientItemId !== null);
  await manager.observe();
  assert.equal(store.activeReads, 1);
  assert.equal((await manager.active()).length, 1);
  assert.equal(store.activeReads, 2);
});

test("a terminal grab drops its runtime marks instead of keeping one per grab", async () => {
  const client = new CountingClient({ id: "qbit", protocol: "torrent" });
  const runtime = new GrabManagerRuntime();
  // Two absent reads are enough here; the shipped policy asks for three.
  const { clock, manager } = harness([client], { runtime, vanishAfterMisses: 2 });

  const grab = await manager.grab({ releaseId: "r1", link: LINK_ONE });
  const itemId = grab.clientItemId;
  assert.ok(itemId !== null);
  client.advance(itemId, "downloading", { progress: 0.2 });
  await manager.observe();
  assert.ok(runtime.progressMarks.has(grab.id), "a progress mark exists while downloading");

  // Release-scoped policy state, plus a first absent read that must not survive.
  runtime.turnedDown.add("r1");
  runtime.stallRetries.set("r1", { streak: 2, retryAt: START + DAY });
  await client.remove(itemId);
  await manager.observe();
  assert.ok(runtime.absentStreaks.has(grab.id), "one absent read records the streak");

  clock.advance(11 * MINUTE);
  const vanished = await manager.observe();
  assert.equal(vanished[0]?.grab.state, "vanished");

  assert.equal(runtime.progressMarks.has(grab.id), false);
  assert.equal(runtime.absentStreaks.has(grab.id), false);
  assert.equal(runtime.turnedDown.has("r1"), false);
  assert.equal(runtime.stallRetries.has("r1"), false, "a non-stall ending clears the streak");
});

test("a stall failure keeps the streak it just recorded", async () => {
  const client = new CountingClient({ id: "qbit", protocol: "torrent" });
  const runtime = new GrabManagerRuntime();
  const { clock, manager } = harness([client], { runtime });

  const grab = await manager.grab({ releaseId: "r1", link: LINK_ONE });
  assert.ok(grab.clientItemId !== null);
  client.advance(grab.clientItemId, "downloading", { progress: 0.2 });
  await manager.observe();
  clock.advance(6 * HOUR + 1);
  await manager.observe();
  clock.advance(18 * HOUR);
  const failed = await manager.observe();

  assert.equal(failed[0]?.grab.state, "failed");
  assert.equal(failed[0]?.reason, "stalled-too-long");
  assert.equal(manager.stallStreakFor("r1"), 1, "the backoff the next send waits on is not cleared");
  assert.equal(manager.nextSendAt("r1"), clock.now() + DAY);
  assert.equal(runtime.progressMarks.has(grab.id), false);
});

test("an end reason code becomes a sentence and a next step", () => {
  const refused = describeGrabEndReason("send-refused:rejected");
  assert.equal(refused?.code, "send-refused:rejected");
  assert.match(refused?.label ?? "", /refused the torrent/);
  assert.match(refused?.hint ?? "", /already holds this release/);

  const auth = describeGrabEndReason("send-refused:auth");
  assert.match(auth?.label ?? "", /refused the sign-in/);
  assert.match(auth?.hint ?? "", /Settings → Downloads & import → Clients/);

  const stalled = describeGrabEndReason("stalled-too-long");
  assert.match(stalled?.label ?? "", /stalled with no progress/);
  assert.equal(stalled?.hint, null);

  const unknown = describeGrabEndReason("brand-new-reason");
  assert.equal(unknown?.label, "brand new reason.");
  assert.equal(describeGrabEndReason(null), null);
});
