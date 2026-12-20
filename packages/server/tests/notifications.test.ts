/**
 * The notification routes, mounted the way `app.ts` will mount them.
 *
 * A stub store and a captured POST, not the dispatcher: this file pins the HTTP
 * contract — the masked read shape, the synthetic test envelope, the outcome
 * mapping where a refused webhook is our 200, and the refusal when no URL is
 * configured. It never opens a database and never touches a network.
 */

import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { NotificationCursorState, NotificationPost } from "@freebootarr/core";
import type { NotificationDeps, NotificationStatusView } from "../src/notifications.js";

type NotificationRoutes = typeof import("../src/notifications.js");

interface ErrorPayload {
  error: { message: string };
}

interface TestPayload {
  ok: boolean;
  at: string;
  status?: number;
  reason?: string;
}

const WEBHOOK =
  "https://hooks.example.test/services/T000/B000/secret-token?token=query-secret";

const CLOCK = Date.parse("2026-12-05T10:10:00.000Z");

class StatusStore {
  state: NotificationCursorState = {
    lastEventId: 12,
    updatedAt: CLOCK - 60_000,
    delivered: 9,
    failed: 1,
    lastFailure: {
      eventId: 11,
      at: CLOCK - 120_000,
      reason: "POST /services/T000/B000/secret-token?token=query-secret answered 500",
    },
  };
  pending = 2;
  countAfterCalls: { afterId: number; types: readonly string[] }[] = [];

  read(): NotificationCursorState {
    return this.state;
  }

  countAfter(afterId: number, types: readonly string[]): number {
    this.countAfterCalls.push({ afterId, types });
    return this.pending;
  }
}

interface Captured {
  url: string;
  body: string;
}

let store: StatusStore;
let posted: Captured[];
let nextPostError: Error | null;
let deps: NotificationDeps;

const post: NotificationPost = async (input) => {
  posted.push({ url: input.url, body: input.body });
  if (nextPostError !== null) throw nextPostError;
  return { status: 204 };
};

let routes: NotificationRoutes;
let helpers: typeof import("../src/http.js");
let server: http.Server;
let base: string;

before(async () => {
  routes = await import("../src/notifications.js");
  helpers = await import("../src/http.js");

  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    void routes
      .handleNotifications(
        request,
        response,
        url,
        url.pathname,
        request.method ?? "GET",
        deps,
      )
      .then((handled) => {
        if (!handled) helpers.send(response, 404, { error: { message: "not ours" } });
      })
      .catch((error: unknown) => {
        if (error instanceof helpers.HttpError) {
          helpers.send(response, error.status, {
            error: {
              message: error.message,
              ...(error.details === undefined ? {} : { details: error.details }),
            },
          });
          return;
        }
        helpers.send(response, 500, { error: { message: "internal error" } });
      });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  store = new StatusStore();
  posted = [];
  nextPostError = null;
  deps = {
    config: () => ({ webhookUrl: WEBHOOK, events: ["job.failed", "wanted.added"] }),
    store,
    post,
    now: () => CLOCK,
  };
});

async function get(path: string): Promise<{ status: number; body: any; headers: Headers }> {
  const response = await fetch(`${base}${path}`);
  return { status: response.status, body: await response.json(), headers: response.headers };
}

async function sendTest(): Promise<{ status: number; body: any }> {
  const response = await fetch(`${base}/api/notifications/test`, { method: "POST" });
  return { status: response.status, body: await response.json() };
}

test("GET /api/notifications publishes the cursor, the backlog and the host only", async () => {
  const answer = await get("/api/notifications");
  assert.equal(answer.status, 200);

  const view = (answer.body as { notifications: NotificationStatusView }).notifications;
  assert.equal(view.configured, true);
  assert.deepEqual(view.webhook, { configured: true, host: "hooks.example.test" });
  assert.deepEqual(view.events, ["job.failed", "wanted.added"]);
  assert.deepEqual(view.cursor, {
    lastEventId: 12,
    updatedAt: "2026-12-05T10:09:00.000Z",
    ageMs: 60_000,
    delivered: 9,
    failed: 1,
  });
  assert.equal(view.pending, 2);
  assert.deepEqual(store.countAfterCalls, [
    { afterId: 12, types: ["job.failed", "wanted.added"] },
  ]);

  const text = JSON.stringify(answer.body);
  assert.ok(!text.includes("services/T000"), "the path must not be published");
  assert.ok(!text.includes("query-secret"), "the query must not be published");
  assert.ok(!text.includes("secret-token"), "the path token must not be published");
  assert.match(view.lastFailure?.reason ?? "", /\[webhook\]/);
});

test("a blank webhook is reported as off, and the test route refuses to invent a target", async () => {
  deps = { ...deps, config: () => ({ webhookUrl: "   ", events: ["job.failed"] }) };

  const status = await get("/api/notifications");
  assert.equal(status.status, 200);
  const view = (status.body as { notifications: NotificationStatusView }).notifications;
  assert.equal(view.configured, false);
  assert.deepEqual(view.webhook, { configured: false, host: null });

  const refused = await sendTest();
  assert.equal(refused.status, 400);
  assert.match((refused.body as ErrorPayload).error.message, /webhook_url is blank/);
  assert.equal(posted.length, 0);
});

test("POST /api/notifications/test posts the synthetic envelope and touches no cursor", async () => {
  const answer = await sendTest();

  assert.equal(answer.status, 200);
  const body = answer.body as TestPayload;
  assert.equal(body.ok, true);
  assert.equal(body.status, 204);
  assert.equal(body.at, "2026-12-05T10:10:00.000Z");

  assert.equal(posted.length, 1);
  const [delivery] = posted;
  assert.ok(delivery !== undefined, "the webhook was posted once");
  assert.equal(delivery.url, WEBHOOK);
  const envelope = JSON.parse(delivery.body) as {
    source: string;
    version: number;
    event: { id: number; type: string; actor: string; payload: Record<string, unknown> };
  };
  assert.equal(envelope.source, "freebootarr");
  assert.equal(envelope.version, 1);
  assert.equal(envelope.event.id, 0, "a synthetic event is visibly not a stream row");
  assert.equal(envelope.event.type, "notifications.test");
  assert.equal(envelope.event.actor, "api:notifications");
  assert.equal(envelope.event.payload.test, true);

  // A test consumes no event and advances nothing: the store was only read.
  assert.equal(store.countAfterCalls.length, 0);
});

test("a webhook that answers 500 is a reported failure with our 200, and the reason is scrubbed", async () => {
  nextPostError = new Error(`POST ${WEBHOOK} answered 500`);

  const answer = await sendTest();

  assert.equal(answer.status, 200, "the test succeeded: it learned the webhook refused");
  const body = answer.body as TestPayload;
  assert.equal(body.ok, false);
  assert.match(body.reason ?? "", /answered 500/);
  assert.ok(!(body.reason ?? "").includes("secret-token"));
  assert.ok(!(body.reason ?? "").includes("query-secret"));
  assert.match(body.reason ?? "", /\[webhook\]/);
});

test("the router declines a path it does not own and refuses the wrong method", async () => {
  const handled = await routes.handleNotifications(
    {} as IncomingMessage,
    {} as ServerResponse,
    new URL("http://localhost/api/settings"),
    "/api/settings",
    "GET",
    deps,
  );
  assert.equal(handled, false);

  const wrong = await fetch(`${base}/api/notifications`, { method: "POST" });
  assert.equal(wrong.status, 405);
  assert.equal(wrong.headers.get("allow"), "GET");
  assert.match(((await wrong.json()) as ErrorPayload).error.message, /not allowed/);
});
