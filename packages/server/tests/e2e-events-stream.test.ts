/**
 * The live event stream over HTTP: resume, live tail, and the refusals.
 *
 * The stream reads the same table `GET /api/events` reads, so the spec appends
 * real decision events through the real decision route, confirms each landed
 * in the JSON feed, and only then opens the socket. Resumability is tested two
 * ways — `?afterId=` and the `Last-Event-ID` header that wins over it — and a
 * fresh connection is proven to start at the tail instead of replaying the
 * history it did not ask for.
 *
 * Every connection is closed with an `AbortSignal` and the server's client
 * registry is polled back to zero, because "the handler returned" is not the
 * same fact as "the timer and the registry entry are gone".
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import { callJson, postJson, startE2eApp, type E2eApp } from "./e2e-support.js";

interface SseReader {
  readonly status: number;
  readonly contentType: string | null;
  readonly headers: Headers;
  readonly text: string;
  waitFor(predicate: (text: string) => boolean, what: string, timeoutMs?: number): Promise<string>;
  close(): Promise<void>;
}

const SUBJECTS = {
  a: "e2e-stream-a",
  b: "e2e-stream-b",
  c: "e2e-stream-c",
  d: "e2e-stream-d",
} as const;

let app: E2eApp;
let streamModule: typeof import("../src/events-stream.js");
const openControllers = new Set<AbortController>();
const ids: Record<keyof typeof SUBJECTS, number> = { a: 0, b: 0, c: 0, d: 0 };

before(async () => {
  app = await startE2eApp();
  streamModule = await import("../src/events-stream.js");
  assert.equal(streamModule.eventStreamClientCount(), 0);

  for (const key of ["a", "b", "c"] as const) {
    ids[key] = await appendDecision(SUBJECTS[key]);
  }
});

after(async () => {
  for (const controller of openControllers) controller.abort();
  openControllers.clear();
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

async function appendDecision(subjectId: string): Promise<number> {
  const created = await postJson(app, "/api/decisions", {
    mediaType: "movie",
    subjectKind: "movie",
    subjectId,
    subjectName: "E2E Stream Subject",
    action: "import",
    outcome: "approved",
    release: { indexerId: "e2e-indexer", guid: `${subjectId}-guid` },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));

  const listed = await callJson(
    app,
    `/api/events?type=decision.recorded&subjectId=${encodeURIComponent(subjectId)}&limit=10`,
  );
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  const event = (listed.body.events as { id: number; subjectId: string }[]).find(
    (candidate) => candidate.subjectId === subjectId,
  );
  assert.ok(event, "the appended decision is in the event feed");
  return event.id;
}

async function openSse(route: string, headers: Record<string, string> = {}): Promise<SseReader> {
  const controller = new AbortController();
  openControllers.add(controller);
  const response = await fetch(`${app.base}${route}`, {
    signal: controller.signal,
    headers: { accept: "text/event-stream", ...headers },
  });
  assert.ok(response.body, "an SSE response has a body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";

  return {
    status: response.status,
    contentType: response.headers.get("content-type"),
    headers: response.headers,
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

test("?afterId= replays only the rows past the cursor", async () => {
  const stream = await openSse(`/api/events/stream?afterId=${ids.a}`);
  try {
    assert.equal(stream.status, 200);
    assert.match(stream.contentType ?? "", /^text\/event-stream/);
    assert.equal(stream.headers.get("cache-control"), "no-store");
    assert.equal(stream.headers.get("x-accel-buffering"), "no");
    const text = await stream.waitFor(
      (candidate) =>
        candidate.includes(`"subjectId":"${SUBJECTS.b}"`) &&
        candidate.includes(`"subjectId":"${SUBJECTS.c}"`),
      "the rows after the cursor",
    );
    assert.ok(text.includes(`: connected after id ${ids.a}`));
    assert.equal(text.includes(`"subjectId":"${SUBJECTS.a}"`), false, "the cursor row is not replayed");
  } finally {
    await stream.close();
  }
  await waitFor(() => streamModule.eventStreamClientCount() === 0, "the client registry to empty");
});

test("Last-Event-ID wins over ?afterId= when both are present", async () => {
  const stream = await openSse(`/api/events/stream?afterId=${ids.a}`, {
    "last-event-id": String(ids.b),
  });
  try {
    assert.equal(stream.status, 200);
    const text = await stream.waitFor(
      (candidate) => candidate.includes(`"subjectId":"${SUBJECTS.c}"`),
      "the row after the header cursor",
    );
    assert.ok(text.includes(`: connected after id ${ids.b}`), "the header is the cursor");
    assert.equal(text.includes(`"subjectId":"${SUBJECTS.b}"`), false);
  } finally {
    await stream.close();
  }
  await waitFor(() => streamModule.eventStreamClientCount() === 0, "the client registry to empty");
});

test("a fresh connection starts at the tail and then delivers a live append", async () => {
  const newest = await callJson(app, "/api/events?limit=1");
  assert.equal(newest.status, 200, JSON.stringify(newest.body));
  const tail = (newest.body.events as { id: number }[])[0]?.id;
  assert.equal(typeof tail, "number");

  const stream = await openSse("/api/events/stream");
  try {
    assert.equal(stream.status, 200);
    const opened = await stream.waitFor(
      (candidate) => candidate.includes(`: connected after id ${tail}`),
      "the tail cursor",
    );
    assert.equal(opened.includes(`"subjectId":"${SUBJECTS.a}"`), false, "history is not replayed");

    ids.d = await appendDecision(SUBJECTS.d);
    assert.ok(ids.d > (tail as number));

    const live = await stream.waitFor(
      (candidate) => candidate.includes(`"subjectId":"${SUBJECTS.d}"`),
      "the live append",
      8000,
    );
    // A row is an unnamed frame, so the type must be in the payload — which is
    // the whole reason the dashboard no longer keeps its own list of types.
    assert.equal(live.includes(`event: decision.recorded`), false, "a row frame carries no name");
    assert.ok(live.includes(`"type":"decision.recorded"`));
  } finally {
    await stream.close();
  }
  await waitFor(() => streamModule.eventStreamClientCount() === 0, "the client registry to empty");
});

test("a malformed cursor is a 400 and the verb is bounded", async () => {
  const notInteger = await callJson(app, "/api/events/stream?afterId=abc");
  assert.equal(notInteger.status, 400, JSON.stringify(notInteger.body));
  assert.match(String(notInteger.body.error.message), /afterId must be an integer/);

  const negative = await callJson(app, "/api/events/stream?afterId=-1");
  assert.equal(negative.status, 400, JSON.stringify(negative.body));
  assert.match(String(negative.body.error.message), /afterId must not be negative/);

  const wrongMethod = await callJson(app, "/api/events/stream", { method: "PUT" });
  assert.equal(wrongMethod.status, 405, JSON.stringify(wrongMethod.body));
  assert.equal(wrongMethod.headers.get("allow"), "GET");
});

test("a forwarding proxy receives stream frames before the upstream response ends", async () => {
  const upstreams = new Set<http.ClientRequest>();
  const proxy = http.createServer((request, response) => {
    const upstream = http.request(
      `${app.base}${request.url ?? "/"}`,
      { headers: request.headers, agent: false },
      (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      },
    );
    upstreams.add(upstream);
    upstream.on("close", () => upstreams.delete(upstream));
    upstream.on("error", () => response.destroy());
    upstream.end();
  });
  const base = await new Promise<string>((resolve) => {
    proxy.listen(0, "127.0.0.1", () => {
      const address = proxy.address();
      resolve(`http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`);
    });
  });
  const controller = new AbortController();
  try {
    const response = await fetch(`${base}/api/events/stream?afterId=${ids.a}`, {
      signal: controller.signal,
      headers: { accept: "text/event-stream" },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-accel-buffering"), "no");
    const reader = response.body?.getReader();
    assert.ok(reader, "the proxy response has a body");
    const decoder = new TextDecoder();
    let text = "";
    const deadline = Date.now() + 5000;
    while (!text.includes(`"subjectId":"${SUBJECTS.b}"`)) {
      if (Date.now() > deadline) throw new Error("the proxy did not deliver stream frames");
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
    }
    assert.ok(text.includes(`"subjectId":"${SUBJECTS.b}"`));
    assert.equal(text.includes(`"subjectId":"${SUBJECTS.a}"`), false);
  } finally {
    controller.abort();
    for (const upstream of upstreams) upstream.destroy();
    proxy.closeAllConnections();
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
  }
});
