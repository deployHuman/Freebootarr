/**
 * The notification dispatcher: delivery, refusal, restart, bounds and the off
 * state.
 *
 * Most tests drive `dispatchNotifications` over an in-memory store, a captured
 * POST and a moved clock, so no network and no process database are involved.
 * The last section opens the real `notification_cursor` table in a temporary
 * state directory, because the forward-only guard and the SQL round trip are
 * part of the contract a stub cannot prove.
 */

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { at } from "./support-at.js";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-notifications-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type DispatchModule = typeof import("../src/notifications/dispatch.js");
type PersistModule = typeof import("../src/persist/notifications.js");
type EventsModule = typeof import("../src/events/index.js");
type DbModule = typeof import("../src/db.js");
type MigrationsModule = typeof import("../src/migrations.js");
type NotificationAdvance = import("../src/notifications/index.js").NotificationAdvance;
type NotificationCursorState = import("../src/notifications/index.js").NotificationCursorState;
type NotificationEvent = import("../src/notifications/index.js").NotificationEvent;
type NotificationStore = import("../src/notifications/index.js").NotificationStore;
type NotificationDispatchResult = import("../src/notifications/dispatch.js").NotificationDispatchResult;
type NewEvent = import("../src/events/index.js").NewEvent;
type SettingsModule = typeof import("../src/settings.js");
type NotificationsDefaults = typeof import("../src/notifications/defaults.js");
type JobsDefaults = typeof import("../src/jobs/defaults.js");
type LogsModule = typeof import("../src/logs/index.js");

let dispatch: DispatchModule;
let persist: PersistModule;
let events: EventsModule;
let dbmod: DbModule;
let migrations: MigrationsModule;
let settings: SettingsModule;
let notificationDefaults: NotificationsDefaults;
let jobsDefaults: JobsDefaults;
let logs: LogsModule;

before(async () => {
  dispatch = await import("../src/notifications/dispatch.js");
  persist = await import("../src/persist/notifications.js");
  events = await import("../src/events/index.js");
  dbmod = await import("../src/db.js");
  migrations = await import("../src/migrations.js");
  settings = await import("../src/settings.js");
  notificationDefaults = await import("../src/notifications/defaults.js");
  jobsDefaults = await import("../src/jobs/defaults.js");
  logs = await import("../src/logs/index.js");
  migrations.migrate();
});

after(() => {
  dbmod?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

const CLOCK_START = Date.parse("2026-12-05T10:00:00.000Z");
const WEBHOOK = "https://hooks.example.test/services/T000/B000/secret-token?token=query-secret";

interface Posted {
  url: string;
  body: string;
}

/**
 * The store seam, with the SQL store's two invariants: the cursor only moves
 * forward, and the counters only move with it.
 */
class MemoryStore implements NotificationStore {
  readonly events: NotificationEvent[];
  advances: NotificationAdvance[] = [];
  private cursor: NotificationCursorState = {
    lastEventId: 0,
    updatedAt: null,
    delivered: 0,
    failed: 0,
    lastFailure: null,
  };

  constructor(events: readonly NotificationEvent[]) {
    this.events = [...events];
  }

  read(): NotificationCursorState {
    return { ...this.cursor };
  }

  listAfter(
    afterId: number,
    types: readonly string[],
    limit: number,
  ): NotificationEvent[] {
    return this.events
      .filter((event) => event.id > afterId && types.includes(event.type))
      .slice(0, limit);
  }

  countAfter(afterId: number, types: readonly string[]): number {
    return this.events.filter((event) => event.id > afterId && types.includes(event.type)).length;
  }

  advance(update: NotificationAdvance): void {
    this.advances.push(update);
    if (update.lastEventId <= this.cursor.lastEventId) return;
    this.cursor = {
      lastEventId: update.lastEventId,
      updatedAt: update.at,
      delivered: this.cursor.delivered + update.delivered,
      failed: this.cursor.failed + update.failed,
      lastFailure: update.failure ?? this.cursor.lastFailure,
    };
  }
}

function event(
  id: number,
  type = "job.failed",
  payload: Record<string, unknown> = { jobId: `job-${id}` },
): NotificationEvent {
  return {
    id,
    at: new Date(CLOCK_START + id * 1000).toISOString(),
    type,
    actor: "core:jobs",
    payload,
  };
}

interface Harness {
  readonly store: MemoryStore;
  readonly posted: Posted[];
  readonly recorded: NewEvent[];
  readonly run: () => Promise<NotificationDispatchResult>;
  readonly failOn: (id: number | null) => void;
  readonly abort: () => void;
  readonly clock: { value: number };
}

/**
 * One dispatcher, rebuilt per run so a "restart" is a new call over the same
 * store — exactly what a process restart looks like to the cursor.
 */
function harness(
  store: MemoryStore,
  options: {
    webhookUrl?: string;
    events?: readonly string[];
    failOn?: number | null;
  } = {},
): Harness {
  const posted: Posted[] = [];
  const recorded: NewEvent[] = [];
  const clock = { value: CLOCK_START };
  const controller = new AbortController();
  const state = { failOn: options.failOn ?? null };

  const run = async () =>
    dispatch.dispatchNotifications({
      store,
      post: async (input) => {
        posted.push({ url: input.url, body: input.body });
        const envelope = JSON.parse(input.body) as { event: { id: number } };
        if (state.failOn === envelope.event.id) {
          throw new Error(`POST ${input.url} answered 500`);
        }
        return { status: 204 };
      },
      config: {
        webhookUrl: options.webhookUrl ?? WEBHOOK,
        events: options.events ?? ["job.failed"],
      },
      now: () => clock.value,
      record: (entry) => recorded.push(entry),
      signal: controller.signal,
    });

  return {
    store,
    posted,
    recorded,
    run,
    failOn: (id) => {
      state.failOn = id;
    },
    abort: () => controller.abort(),
    clock,
  };
}

test("a delivered event advances the cursor exactly once and is not re-sent", async () => {
  const store = new MemoryStore([event(1), event(2), event(3, "settings.changed")]);
  const rig = harness(store);

  const first = await rig.run();
  assert.deepEqual(
    { configured: first.configured, delivered: first.delivered, failed: first.failed, cursor: first.cursor },
    { configured: true, delivered: 2, failed: 0, cursor: 2 },
  );
  assert.equal(rig.posted.length, 2);
  const envelope = JSON.parse(at(rig.posted, 0).body) as {
    source: string;
    version: number;
    deliveredAt: string;
    event: { id: number; type: string; payload: Record<string, unknown> };
  };
  assert.equal(envelope.source, "freebootarr");
  assert.equal(envelope.version, dispatch.NOTIFICATION_ENVELOPE_VERSION);
  assert.equal(envelope.deliveredAt, new Date(CLOCK_START).toISOString());
  assert.equal(envelope.event.id, 1);
  assert.equal(envelope.event.type, "job.failed");
  assert.deepEqual(envelope.event.payload, { jobId: "job-1" });

  const second = await rig.run();
  assert.equal(second.delivered, 0);
  assert.equal(rig.posted.length, 2, "a delivered event must not be sent twice");
  assert.equal(store.read().delivered, 2);
});

test("a decision event carries its explanation in one stable block; other events do not", async () => {
  const decision = event(1, "decision.recorded", {
    decisionId: 7,
    subjectName: "Artist — Album",
    action: "grab",
    outcome: "rejected",
    gate: "quality-floor",
    reasons: [
      { code: "quality-floor", severity: "reject", message: "below the floor", source: "rater" },
    ],
    quality: { raterId: "music-rater", raterVersion: 3, rank: 4, label: "MP3 320" },
    score: 0.42,
    release: { indexerId: "torznab-a", guid: "g-1" },
  });
  const rig = harness(new MemoryStore([decision]), { events: ["decision.recorded"] });
  await rig.run();

  const envelope = JSON.parse(at(rig.posted, 0).body) as {
    version: number;
    explanation?: {
      decisionId: number;
      outcome: string | null;
      gate: string | null;
      reasons: { code: string; severity: string; message: string; source: string | null }[];
      score: number | null;
      quality: Record<string, unknown> | null;
      indexerId: string | null;
    };
  };
  assert.equal(envelope.version, dispatch.NOTIFICATION_ENVELOPE_VERSION);
  assert.deepEqual(envelope.explanation, {
    decisionId: 7,
    outcome: "rejected",
    gate: "quality-floor",
    reasons: [
      { code: "quality-floor", severity: "reject", message: "below the floor", source: "rater" },
    ],
    score: 0.42,
    quality: { raterId: "music-rater", raterVersion: 3, rank: 4, label: "MP3 320" },
    indexerId: "torznab-a",
  });

  const plain = harness(new MemoryStore([event(1)]), { events: ["job.failed"] });
  await plain.run();
  const withoutDecision = JSON.parse(at(plain.posted, 0).body) as Record<string, unknown>;
  assert.equal("explanation" in withoutDecision, false);
});

test("a failed delivery is recorded, scrubbed, and the cursor still moves past it", async () => {
  const store = new MemoryStore([event(1), event(2), event(3)]);
  const rig = harness(store, { failOn: 2 });

  const result = await rig.run();

  assert.equal(result.delivered, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.skipped, 1, "the page stops after a failure");
  assert.equal(result.cursor, 2, "the poison event does not block the queue");

  assert.equal(rig.recorded.length, 1);
  const failure = at(rig.recorded, 0);
  assert.equal(failure.type, dispatch.NOTIFICATION_DELIVERY_FAILED);
  assert.equal(failure.subjectId, "2");
  assert.equal(failure.payload?.eventId, 2);
  assert.match(String(failure.payload?.reason), /answered 500/);
  assert.ok(!String(failure.payload?.reason).includes("secret"), "the token is scrubbed");
  assert.ok(!String(failure.payload?.reason).includes("?token"), "the query is scrubbed");

  const state = store.read();
  assert.equal(state.lastEventId, 2);
  assert.equal(state.failed, 1);
  assert.equal(state.delivered, 1);
  assert.equal(state.lastFailure?.eventId, 2);
  const lastFailure = state.lastFailure;
  assert.ok(lastFailure !== null, "the failure is recorded");
  assert.ok(!lastFailure.reason.includes("secret"));

  // The next run starts after the recorded failure and finishes the page.
  rig.failOn(null);
  const next = await rig.run();
  assert.equal(next.delivered, 1);
  assert.equal(next.cursor, 3);
});

test("a restart resumes after the cursor instead of replaying the stream", async () => {
  // Event 3 is outside the subscription, so the cursor legitimately jumps from
  // 2 to 4 later — the unsubscribed row is skipped by configuration, not loss.
  const store = new MemoryStore([event(1), event(2), event(3, "settings.changed")]);
  const first = harness(store);
  await first.run();
  assert.equal(first.posted.length, 2);
  assert.equal(store.read().lastEventId, 2);

  // A row arrives while the process is down, then a new dispatcher opens over
  // the same store: the same thing a restart sees.
  store.events.push(event(4));
  const restarted = harness(store);
  const result = await restarted.run();

  assert.equal(result.delivered, 1);
  assert.deepEqual(
    restarted.posted.map((entry) => (JSON.parse(entry.body) as { event: { id: number } }).event.id),
    [4],
  );
  assert.equal(store.read().lastEventId, 4);
});

test("one run delivers at most a page, and the next run continues", async () => {
  const many = Array.from({ length: dispatch.NOTIFICATION_PAGE_SIZE + 5 }, (_, index) =>
    event(index + 1),
  );
  const store = new MemoryStore(many);
  const rig = harness(store);

  const first = await rig.run();
  assert.equal(first.delivered, dispatch.NOTIFICATION_PAGE_SIZE);
  assert.equal(first.cursor, dispatch.NOTIFICATION_PAGE_SIZE);
  assert.equal(rig.posted.length, dispatch.NOTIFICATION_PAGE_SIZE);

  const second = await rig.run();
  assert.equal(second.delivered, 5);
  assert.equal(second.cursor, many.length);
});

test("a blank URL or an empty subscription is a no-op that leaves the cursor alone", async () => {
  const store = new MemoryStore([event(1), event(2)]);

  const off = await harness(store, { webhookUrl: "   " }).run();
  assert.equal(off.configured, false);
  assert.equal(off.delivered, 0);
  assert.equal(off.cursor, 0);
  assert.match(String(off.reason), /webhook_url is blank/);
  assert.equal(store.advances.length, 0, "the off state does not advance");

  const unsubscribed = await harness(store, { events: [] }).run();
  assert.equal(unsubscribed.configured, false);
  assert.equal(unsubscribed.cursor, 0);
  assert.match(String(unsubscribed.reason), /events is empty/);
  assert.equal(store.advances.length, 0, "nothing subscribed means nothing skipped");

  // The backlog is still there, so enabling delivery later replays it.
  assert.equal(store.countAfter(0, ["job.failed"]), 2);
});

test("an aborted attempt does not advance the cursor", async () => {
  const store = new MemoryStore([event(1), event(2)]);
  const rig = harness(store);
  rig.abort();

  const result = await rig.run();
  assert.equal(result.delivered, 0);
  assert.equal(result.skipped, 2);
  assert.equal(store.read().lastEventId, 0);
});

test("an abort while a POST is in flight rethrows and leaves that event unread", async () => {
  const store = new MemoryStore([event(1)]);
  const controller = new AbortController();
  await assert.rejects(
    () =>
      dispatch.dispatchNotifications({
        store,
        post: async () => {
          controller.abort();
          throw new Error("the attempt was aborted");
        },
        config: { webhookUrl: WEBHOOK, events: ["job.failed"] },
        now: () => CLOCK_START,
        record: () => assert.fail("an abort is not a delivery failure"),
        signal: controller.signal,
      }),
    /aborted/,
  );
  assert.equal(store.read().lastEventId, 0);
  assert.equal(store.advances.length, 0);
});

test("scrubbing removes the path, the query and a bare URL from a reason", () => {
  const scrubbed = dispatch.scrubNotificationReason(
    `POST ${WEBHOOK} failed while calling /services/T000/B000/secret-token?token=query-secret`,
    WEBHOOK,
  );
  assert.ok(!scrubbed.includes("secret-token"));
  assert.ok(!scrubbed.includes("query-secret"));
  assert.match(scrubbed, /\[webhook\]/);
});

test("the shared-client sender reaches a loopback webhook and posts the envelope", async () => {
  const received: { body: string; contentType: string | undefined; userAgent: string | undefined }[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.push({
        body: Buffer.concat(chunks).toString("utf8"),
        contentType: request.headers["content-type"],
        userAgent: request.headers["user-agent"],
      });
      response.writeHead(204);
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  const url = `http://127.0.0.1:${address.port}/hook`;

  try {
    const store = new MemoryStore([event(1)]);
    const result = await dispatch.dispatchNotifications({
      store,
      post: dispatch.createWebhookPost(),
      config: { webhookUrl: url, events: ["job.failed"] },
      now: () => CLOCK_START,
      record: () => assert.fail("a healthy webhook records no failure"),
    });

    assert.equal(result.delivered, 1);
    assert.equal(result.cursor, 1);
    assert.equal(received.length, 1);
    assert.match(received[0]?.contentType ?? "", /application\/json/);
    assert.match(received[0]?.userAgent ?? "", /^Freebootarr\//);
    const envelope = JSON.parse(at(received, 0).body) as {
      source: string;
      event: { id: number; type: string };
    };
    assert.equal(envelope.source, "freebootarr");
    assert.equal(envelope.event.id, 1);
    assert.equal(envelope.event.type, "job.failed");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("settings accept blank or http(s), and refuse a bad subscription", () => {
  const blank = settings.applyUpdates(new Map(), [
    { key: "notifications.webhook_url", value: "" },
  ]);
  assert.equal(blank.ok, true, "blank is the documented off state");

  const accepted = settings.applyUpdates(new Map(), [
    { key: "notifications.webhook_url", value: WEBHOOK },
    { key: "notifications.events", value: ["job.failed", "wanted.added"] },
  ]);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));

  for (const value of ["ftp://hooks.example.test/x", "not a url", "hooks.example.test"]) {
    const refused = settings.applyUpdates(new Map(), [
      { key: "notifications.webhook_url", value },
    ]);
    assert.equal(refused.ok, false, `${value} must be refused`);
    if (!refused.ok) assert.equal(refused.errors[0]?.path, "notifications.webhook_url");
  }

  const duplicate = settings.applyUpdates(new Map(), [
    { key: "notifications.events", value: ["job.failed", "job.failed"] },
  ]);
  assert.equal(duplicate.ok, false, "a duplicate subscription is refused");
  const wrongShape = settings.applyUpdates(new Map(), [
    { key: "notifications.events", value: ["Job.Failed"] },
  ]);
  assert.equal(wrongShape.ok, false, "event types are lowercase");
});

test("the shipped notifications-poll handler delivers and reports the four counts", async () => {
  const received: string[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.push(Buffer.concat(chunks).toString("utf8"));
      response.writeHead(204);
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/job`;

  try {
    new persist.SqlNotificationStore().clear();
    settings.writeSettings(
      [
        { key: "notifications.webhook_url", value: url },
        { key: "notifications.events", value: ["notifications.fixture.job"] },
      ],
      "test:notify",
    );
    const recorded = events.appendEvent({
      type: "notifications.fixture.job",
      actor: "test:notify",
      payload: { source: "the job handler test" },
    });

    const summary = (await notificationDefaults.createNotificationsPollHandler()({
      now: CLOCK_START,
      signal: new AbortController().signal,
      log: logs.NOOP_LOGGER,
      emit: () => undefined,
    })) as Record<string, unknown>;

    assert.equal(summary.configured, true);
    assert.equal(summary.delivered, 1);
    assert.equal(summary.failed, 0);
    assert.equal(summary.skipped, 0);
    assert.equal(summary.cursor, recorded.id);
    assert.equal(received.length, 1);
    const envelope = JSON.parse(at(received, 0)) as { event: { id: number } };
    assert.equal(envelope.event.id, recorded.id);
  } finally {
    settings.resetSetting("notifications.webhook_url", "test:notify");
    settings.resetSetting("notifications.events", "test:notify");
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("the default job table carries notifications-poll with a real handler", () => {
  const definition = jobsDefaults
    .defaultJobDefinitions()
    .find((job) => job.id === "notifications-poll");

  assert.ok(definition !== undefined, "the job must be in the shipped table");
  assert.equal(definition?.everyMs, 60_000, "the cadence is one home");
  assert.equal(typeof definition?.handler, "function");
});

// ------------------------------------------------------- the durable cursor

function resetCursor(): void {
  new persist.SqlNotificationStore().clear();
}

test("the SQL cursor only moves forward and the schema refuses a rewind", () => {
  resetCursor();
  const store = new persist.SqlNotificationStore();
  assert.equal(store.read().lastEventId, 0);
  assert.equal(store.read().updatedAt, null);

  store.advance({ lastEventId: 5, at: CLOCK_START, delivered: 1, failed: 0 });
  assert.equal(store.read().lastEventId, 5);
  assert.equal(store.read().delivered, 1);

  // A replay of an earlier step is a no-op, counters included.
  store.advance({ lastEventId: 3, at: CLOCK_START + 1, delivered: 1, failed: 0 });
  assert.equal(store.read().lastEventId, 5);
  assert.equal(store.read().delivered, 1);

  // The trigger is the backstop for a caller that bypasses the store.
  assert.throws(
    () => dbmod.db().prepare("UPDATE notification_cursor SET last_event_id = 1").run(),
    /never moves backwards/,
  );
});

test("the SQL store reads events after the cursor in id order and counts the backlog", () => {
  resetCursor();
  const before = events.listEvents({ limit: 1 })[0];
  const cursor = before?.id ?? 0;

  const first = events.appendEvent({ type: "notifications.fixture", actor: "test:notify" });
  const other = events.appendEvent({ type: "notifications.other", actor: "test:notify" });
  const second = events.appendEvent({ type: "notifications.fixture", actor: "test:notify" });

  const store = new persist.SqlNotificationStore();
  const page = store.listAfter(cursor, ["notifications.fixture"], 10);
  assert.deepEqual(
    page.map((entry) => entry.id),
    [first.id, second.id],
  );
  assert.ok(!page.some((entry) => entry.id === other.id));
  assert.equal(store.countAfter(cursor, ["notifications.fixture"]), 2);
  assert.deepEqual(store.listAfter(second.id, ["notifications.fixture"], 10), []);
});

test("the SQL cursor keeps the last failure and its counters", () => {
  resetCursor();
  const store = new persist.SqlNotificationStore();
  store.advance({
    lastEventId: 4,
    at: CLOCK_START,
    delivered: 1,
    failed: 1,
    failure: { eventId: 4, at: CLOCK_START, reason: "POST [webhook] answered 500" },
  });

  const state = store.read();
  assert.equal(state.lastEventId, 4);
  assert.equal(state.delivered, 1);
  assert.equal(state.failed, 1);
  assert.deepEqual(state.lastFailure, {
    eventId: 4,
    at: CLOCK_START,
    reason: "POST [webhook] answered 500",
  });

  // A later success keeps the last failure visible rather than clearing it.
  store.advance({ lastEventId: 6, at: CLOCK_START + 1000, delivered: 1, failed: 0 });
  assert.equal(store.read().lastFailure?.eventId, 4);
  assert.equal(store.read().delivered, 2);
});
