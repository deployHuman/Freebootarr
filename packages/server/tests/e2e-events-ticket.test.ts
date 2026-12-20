/**
 * The event stream ticket over HTTP: mint, spend once, refuse the second use.
 *
 * With `auth.enabled` on, an `EventSource` cannot send a header, so the browser
 * mints a single-use ticket over the authenticated API and puts it in the
 * stream URL. This spec proves the three properties that make that safe: the
 * mint needs a credential, the ticket buys exactly one stream connection and
 * nothing else, and a spent ticket is a 401 rather than a second connection.
 *
 * The stream is read through the real socket, frame by frame, and closed with
 * an `AbortSignal`; the server's client registry is then polled until it is
 * empty, so "closed" is observed rather than assumed.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import {
  callJson,
  patchJson,
  postJson,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

const UNAUTHORIZED = {
  error: { message: "unauthorized; a valid API token is required" },
};

interface Minted {
  token: { id: string; prefix: string };
  secret: string;
}

interface SseReader {
  readonly status: number;
  readonly contentType: string | null;
  readonly text: string;
  waitFor(predicate: (text: string) => boolean, what: string, timeoutMs?: number): Promise<string>;
  close(): Promise<void>;
}

let app: E2eApp;
let auth: Minted;
let streamModule: typeof import("../src/events/stream.js");
let sequence = 0;
const openControllers = new Set<AbortController>();

before(async () => {
  app = await startE2eApp();
  const minted = await postJson(app, "/api/tokens", {
    name: "events-ticket-e2e",
    scopes: ["read", "write"],
  });
  assert.equal(minted.status, 201, JSON.stringify(minted.body));
  auth = minted.body as Minted;

  const enabled = await patchJson(app, "/api/settings", {
    updates: [{ key: "auth.enabled", value: true }],
  });
  assert.equal(enabled.status, 200, JSON.stringify(enabled.body));

  // The app is already serving, so this is the module instance it uses.
  streamModule = await import("../src/events/stream.js");
  assert.equal(streamModule.eventStreamClientCount(), 0);
});

after(async () => {
  for (const controller of openControllers) controller.abort();
  openControllers.clear();
  // Give the server a turn to see the client close before closing the app.
  await new Promise((resolve) => setTimeout(resolve, 50));
  await app.close();
});

function timed<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms}ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(
          error instanceof Error
            ? error
            : new Error(typeof error === "string" ? error : `${what} rejected`),
        );
      },
    );
  });
}

async function waitFor(predicate: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`${what} did not happen in ${timeoutMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function openSse(route: string): Promise<SseReader> {
  const controller = new AbortController();
  openControllers.add(controller);
  const response = await fetch(`${app.base}${route}`, {
    signal: controller.signal,
    headers: { accept: "text/event-stream" },
  });
  assert.ok(response.body, "an SSE response has a body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";

  return {
    status: response.status,
    contentType: response.headers.get("content-type"),
    get text() {
      return text;
    },
    async waitFor(predicate, what, timeoutMs = 5000) {
      while (!predicate(text)) {
        const chunk = await timed(reader.read(), timeoutMs, what);
        if (chunk.done) break;
        text += decoder.decode(chunk.value, { stream: true });
      }
      return text;
    },
    async close() {
      controller.abort();
      openControllers.delete(controller);
      try {
        await reader.cancel();
      } catch {
        // The abort already errored the stream; cancelling is best effort.
      }
    },
  };
}

async function mintTicket(): Promise<{ ticket: string; expiresAt: string }> {
  const response = await callJson(app, "/api/events/ticket", {
    method: "POST",
    headers: { authorization: `Bearer ${auth.secret}`, "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body as { ticket: string; expiresAt: string };
}

async function appendDecision(subjectId: string): Promise<number> {
  const created = await callJson(app, "/api/decisions", {
    method: "POST",
    headers: { authorization: `Bearer ${auth.secret}`, "content-type": "application/json" },
    body: JSON.stringify({
      mediaType: "movie",
      subjectKind: "movie",
      subjectId,
      subjectName: "E2E Ticket Subject",
      action: "import",
      outcome: "approved",
      release: { indexerId: "e2e-indexer", guid: `${subjectId}-guid` },
    }),
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));

  const listed = await callJson(
    app,
    `/api/events?type=decision.recorded&subjectId=${encodeURIComponent(subjectId)}&limit=10`,
    { headers: { authorization: `Bearer ${auth.secret}` } },
  );
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  const event = (listed.body.events as { id: number; subjectId: string }[]).find(
    (candidate) => candidate.subjectId === subjectId,
  );
  assert.ok(event, "the appended decision is in the event feed");
  return event.id;
}

test("a ticket needs a credential, buys a stream only, and is not spent elsewhere", async () => {
  const anonymous = await postJson(app, "/api/events/ticket", {});
  assert.equal(anonymous.status, 401, JSON.stringify(anonymous.body));
  assert.deepEqual(anonymous.body, UNAUTHORIZED);

  const ticket = await mintTicket();
  assert.equal(typeof ticket.ticket, "string");
  assert.ok(ticket.ticket.length >= 32);
  assert.ok(Date.parse(ticket.expiresAt) > Date.now());
  assert.equal(JSON.stringify(ticket).includes(auth.secret), false);

  // The JSON feed does not accept a ticket; a ticket is not an API credential.
  const feed = await callJson(
    app,
    `/api/events?ticket=${encodeURIComponent(ticket.ticket)}`,
  );
  assert.equal(feed.status, 401, JSON.stringify(feed.body));
  assert.deepEqual(feed.body, UNAUTHORIZED);

  // That refusal did not spend the ticket: a later stream connect still works.
  const stream = await openSse(
    `/api/events/stream?ticket=${encodeURIComponent(ticket.ticket)}`,
  );
  try {
    assert.equal(stream.status, 200);
    assert.match(stream.contentType ?? "", /^text\/event-stream/);
    const text = await stream.waitFor(
      (candidate) => candidate.includes(": connected after id"),
      "the stream to open",
    );
    assert.match(text, /^retry: \d+$/m);
  } finally {
    await stream.close();
  }
  await waitFor(() => streamModule.eventStreamClientCount() === 0, "the client registry to empty");
});

test("a spent ticket is refused and a fresh one is unaffected", async () => {
  sequence += 1;
  const subjectId = `e2e-ticket-subject-${sequence}`;
  const eventId = await appendDecision(subjectId);

  const ticket = await mintTicket();
  const stream = await openSse(
    `/api/events/stream?ticket=${encodeURIComponent(ticket.ticket)}&afterId=${eventId - 1}`,
  );
  try {
    assert.equal(stream.status, 200);
    const text = await stream.waitFor(
      (candidate) =>
        candidate.includes(`"subjectId":"${subjectId}"`) &&
        candidate.includes(`"type":"decision.recorded"`),
      "the decision event on the stream",
    );
    assert.ok(text.includes(`: connected after id ${eventId - 1}`));
  } finally {
    await stream.close();
  }
  await waitFor(() => streamModule.eventStreamClientCount() === 0, "the client registry to empty");

  const reused = await callJson(
    app,
    `/api/events/stream?ticket=${encodeURIComponent(ticket.ticket)}`,
  );
  assert.equal(reused.status, 401, JSON.stringify(reused.body));
  assert.deepEqual(reused.body, UNAUTHORIZED);

  // A different ticket is untouched by the refusal above.
  const fresh = await mintTicket();
  const second = await openSse(
    `/api/events/stream?ticket=${encodeURIComponent(fresh.ticket)}&afterId=${eventId}`,
  );
  try {
    assert.equal(second.status, 200);
    const text = await second.waitFor(
      (candidate) => candidate.includes(`: connected after id ${eventId}`),
      "the second stream to open",
    );
    assert.equal(text.includes(`"subjectId":"${subjectId}"`), false, "no replay past the cursor");
  } finally {
    await second.close();
  }
  await waitFor(() => streamModule.eventStreamClientCount() === 0, "the client registry to empty");
});

test("no ticket on the stream is the same 401 as no token on the feed", async () => {
  const stream = await callJson(app, "/api/events/stream");
  assert.equal(stream.status, 401, JSON.stringify(stream.body));
  assert.deepEqual(stream.body, UNAUTHORIZED);

  const feed = await callJson(app, "/api/events");
  assert.equal(feed.status, 401, JSON.stringify(feed.body));
  assert.deepEqual(feed.body, UNAUTHORIZED);
});
