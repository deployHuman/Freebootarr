/**
 * Notifications, end to end: configure, record, deliver, read the cursor back.
 *
 * The real app boots against a temporary state directory, the webhook is a real
 * local `http.createServer`, and the job runs through
 * `POST /api/jobs/notifications-poll/run` — the same route the dashboard and a
 * terminal use. Nothing here reaches a network or a public host.
 *
 * Two deliveries are pinned: a healthy webhook advances the cursor and the next
 * run sends nothing, and a webhook that answers 500 still advances the cursor
 * but writes a `notifications.delivery_failed` event, because a poison event
 * must not block the queue and must not be dropped in silence.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import {
  callJson,
  patchJson,
  postJson,
  settingValue,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

interface Received {
  body: string;
  contentType: string | undefined;
}

let app: E2eApp;
let healthy: http.Server;
let failing: http.Server;
let healthyUrl: string;
let failingUrl: string;
const received: Received[] = [];
const refused: Received[] = [];

function listen(server: http.Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
    });
  });
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function collect(target: Received[], status: number) {
  return http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      target.push({
        body: Buffer.concat(chunks).toString("utf8"),
        contentType: request.headers["content-type"],
      });
      response.writeHead(status);
      response.end();
    });
  });
}

before(async () => {
  app = await startE2eApp();
  healthy = collect(received, 204);
  healthyUrl = `${await listen(healthy)}/hook?token=e2e-webhook-secret`;
  failing = collect(refused, 500);
  failingUrl = await listen(failing);
});

after(async () => {
  await close(healthy);
  await close(failing);
  await app.close();
});

async function configure(webhookUrl: string, events: string[]): Promise<void> {
  const response = await patchJson(app, "/api/settings", {
    updates: [
      { key: "notifications.webhook_url", value: webhookUrl },
      { key: "notifications.events", value: events },
    ],
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
}

async function runDispatch(): Promise<any> {
  const response = await postJson(app, "/api/jobs/notifications-poll/run", {});
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.run.status, "ok", JSON.stringify(response.body.run));
  return response.body.run;
}

test("a recorded event is delivered once and the cursor survives the next run", async () => {
  const initial = await callJson(app, "/api/notifications");
  assert.equal(initial.status, 200);
  assert.equal(initial.body.notifications.configured, false);
  assert.equal(initial.body.notifications.cursor.lastEventId, 0);

  await configure(healthyUrl, ["e2e.notification"]);

  const settings = await callJson(app, "/api/settings");
  assert.equal(settingValue(settings.body, "notifications.webhook_url"), null);
  assert.equal(app.core.effectiveSettings().notifications.webhook_url, healthyUrl);
  assert.deepEqual(settingValue(settings.body, "notifications.events"), ["e2e.notification"]);

  const recorded = app.core.appendEvent({
    type: "e2e.notification",
    actor: "e2e:test",
    payload: { note: "hello webhook" },
  });

  const run = await runDispatch();
  assert.deepEqual(
    {
      configured: run.summary.configured,
      delivered: run.summary.delivered,
      failed: run.summary.failed,
      cursor: run.summary.cursor,
    },
    { configured: true, delivered: 1, failed: 0, cursor: recorded.id },
  );

  assert.equal(received.length, 1, "the real webhook received exactly one POST");
  const [post] = received;
  assert.ok(post !== undefined, "the webhook received a request");
  assert.match(post.contentType ?? "", /application\/json/);
  const postBody = post.body;
  assert.ok(postBody !== undefined, "the webhook was posted with a body");
  const envelope = JSON.parse(postBody) as {
    source: string;
    version: number;
    event: { id: number; type: string; actor: string; payload: Record<string, unknown> };
  };
  assert.equal(envelope.source, "freebootarr");
  assert.equal(envelope.version, 1);
  assert.equal(envelope.event.id, recorded.id);
  assert.equal(envelope.event.type, "e2e.notification");
  assert.deepEqual(envelope.event.payload, { note: "hello webhook" });

  const status = await callJson(app, "/api/notifications");
  assert.equal(status.status, 200);
  const view = status.body.notifications;
  assert.equal(view.configured, true);
  assert.equal(view.webhook.host, new URL(healthyUrl).host);
  assert.equal(view.cursor.lastEventId, recorded.id);
  assert.equal(view.cursor.delivered, 1);
  assert.equal(view.cursor.failed, 0);
  assert.equal(view.lastFailure, null);

  const text = JSON.stringify(status.body);
  assert.ok(!text.includes("e2e-webhook-secret"), "the query token is never published");
  assert.ok(!text.includes("/hook"), "the path is never published");

  // A second run has nothing past the cursor: one delivery, not two.
  const repeat = await runDispatch();
  assert.equal(repeat.summary.delivered, 0);
  assert.equal(repeat.summary.cursor, recorded.id);
  assert.equal(received.length, 1);
});

test("a webhook that answers 500 is recorded, and the cursor still moves past the event", async () => {
  await configure(failingUrl, ["e2e.failing"]);

  const recorded = app.core.appendEvent({
    type: "e2e.failing",
    actor: "e2e:test",
    payload: { note: "this one will be refused" },
  });

  const run = await runDispatch();
  assert.equal(run.summary.delivered, 0);
  assert.equal(run.summary.failed, 1);
  assert.equal(run.summary.cursor, recorded.id, "a poison event does not block the queue");

  assert.equal(refused.length, 1, "the webhook was called");

  const status = await callJson(app, "/api/notifications");
  const view = status.body.notifications;
  assert.equal(view.cursor.lastEventId, recorded.id);
  assert.equal(view.cursor.failed, 1);
  assert.equal(view.lastFailure?.eventId, recorded.id);
  assert.match(view.lastFailure?.reason ?? "", /answered 500/);
  assert.ok(!String(view.lastFailure?.reason).includes("e2e-webhook-secret"));

  // Rule 3: the delivery failure is on the append-only record, not only in a log.
  const failures = app.core.listEvents({ type: "notifications.delivery_failed", limit: 10 });
  const failure = failures.find((event) => event.subjectId === String(recorded.id));
  assert.ok(failure !== undefined, "the refusal was recorded as an event");
  assert.equal(failure?.payload.eventId, recorded.id);
  assert.equal(failure?.payload.eventType, "e2e.failing");
});

test("old webhook audit rows stay stored but neither reads nor deliveries disclose them", async () => {
  const legacy = "https://hooks.example.test/private/e2e-legacy-path?token=e2e-legacy-query";
  const legacyPayload = {
    key: "notifications.webhook_url",
    before: "",
    after: legacy,
    note: legacy,
  };
  const db = app.core.db();
  const row = db
    .prepare("INSERT INTO events (at_ms, type, actor, payload_json) VALUES (epoch_ms(?), ?, ?, ?)")
    .run(new Date().toISOString(), "settings.changed", "e2e:legacy", JSON.stringify(legacyPayload));
  const legacyId = Number(row.lastInsertRowid);

  await configure(healthyUrl, ["settings.changed"]);
  const storedPayload = (id: number): unknown =>
    db.prepare("SELECT payload_json FROM events WHERE id = ?").get(id)?.payload_json;
  const publicChange = { key: "notifications.webhook_url", before: "", after: null, note: null };
  const feed = await callJson(app, "/api/events?type=settings.changed");
  assert.equal(feed.status, 200);
  const events = feed.body.events as { id: number; payload: typeof publicChange }[];
  assert.deepEqual(events.find((event) => event.id === legacyId)?.payload, publicChange);
  const current = events.find((event) => event.id > legacyId && event.payload.key === publicChange.key);
  assert.ok(current, "the replacement generated an audit row");
  assert.equal(storedPayload(legacyId), JSON.stringify(legacyPayload), "past rows were not rewritten");
  assert.equal(storedPayload(current.id), JSON.stringify({ ...publicChange, before: null }));

  const response = await fetch(`${app.base}/api/events/stream?afterId=${legacyId - 1}`, {
    headers: { accept: "text/event-stream" },
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(response.status, 200);
  assert.ok(response.body);
  const reader = response.body.getReader();
  try {
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes(`"id":${current.id},`)) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
    }
    assert.ok(text.includes(`"id":${legacyId},`), "the historical event is replayed");
    assert.ok(text.includes(`"id":${current.id},`), "the new event is replayed");
    assert.doesNotMatch(text, /e2e-legacy-|e2e-webhook-secret/);
  } finally {
    await reader.cancel();
  }

  await runDispatch();
  const delivered = received
    .map((post) => JSON.parse(post.body) as { event: { id: number; payload: unknown } })
    .find((envelope) => envelope.event.id === legacyId);
  assert.deepEqual(delivered?.event.payload, publicChange, "the outbound envelope masks legacy rows");
});
