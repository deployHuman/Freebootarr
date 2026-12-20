import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { EventRecord } from "@freebootarr/core";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-events-stream-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_LOG_FILE;

type Core = typeof import("@freebootarr/core");
type StreamModule = typeof import("../src/events-stream.js");
type Deps = import("../src/events-stream.js").EventsStreamDeps;

let core: Core;
let stream: StreamModule;
let server: http.Server;
let port = 0;
/** Rebuilt per test; the router reads it on every request. */
let deps: Deps;

const open = new Set<EventClient>();

function baseDeps(overrides: Partial<Deps> = {}): Deps {
  return {
    pollMs: 20,
    heartbeatMs: 150,
    maxPendingEvents: 8,
    pageSize: 1_000,
    retryMs: 1_500,
    ...overrides,
  };
}

before(async () => {
  core = await import("@freebootarr/core");
  core.migrate();
  stream = await import("../src/events-stream.js");
  const httpModule = await import("../src/http.js");

  // The parent mounts this router; the test mounts it the same way, with the
  // app's error envelope, because `app.ts` is another workstream's file.
  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    void stream
      .handleEventsStream(request, response, url, url.pathname, request.method ?? "GET", deps)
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
          httpModule.send(response, error.status, {
            error: { message: error.message },
          });
          return;
        }
        httpModule.send(response, 500, { error: { message: "internal error" } });
      });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  port = address.port;
});

afterEach(async () => {
  for (const client of open) client.close();
  await until(() => stream.eventStreamClientCount() === 0, "every stream to close", 2_000);
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  core.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

interface Frame {
  readonly raw: string;
  comment?: string;
  /** The discriminator: the row's type, or a control frame's name. */
  event?: string;
  /** What the frame itself said in an `event:` line, if anything. */
  namedEvent?: string;
  id?: number;
  retry?: number;
  data?: unknown;
}

/**
 * `event` is the frame's *discriminator*, whatever carries it.
 *
 * A row is an unnamed frame — `EventSource` dispatches it as `message` — so its
 * type comes from the payload. The control frames (`dropped`, `gap`,
 * `stream-error`) are named on purpose. A consumer should not have to care which
 * of the two spelled the type, so this resolves both into `event` and keeps
 * `namedEvent` for the assertions that prove a row carries no name.
 */
function parse(frame: string): Frame {
  const parsed: Frame = { raw: frame };
  let named: string | undefined;
  for (const line of frame.split("\n")) {
    if (line.startsWith(":")) parsed.comment = line.slice(1).trim();
    else if (line.startsWith("retry:")) parsed.retry = Number(line.slice(6).trim());
    else if (line.startsWith("event:")) named = line.slice(6).trim();
    else if (line.startsWith("id:")) parsed.id = Number(line.slice(3).trim());
    else if (line.startsWith("data:")) parsed.data = JSON.parse(line.slice(5).trim()) as unknown;
  }
  if (named !== undefined) parsed.namedEvent = named;
  const payloadType =
    typeof parsed.data === "object" && parsed.data !== null
      ? (parsed.data as { type?: unknown }).type
      : undefined;
  const eventName = named ?? (typeof payloadType === "string" ? payloadType : undefined);
  if (eventName !== undefined) parsed.event = eventName;
  return parsed;
}

class EventClient {
  readonly frames: Frame[] = [];
  status = 0;
  headers: http.IncomingHttpHeaders = {};
  private buffer = "";
  private readonly request: http.ClientRequest;
  private readonly response: http.IncomingMessage;

  constructor(request: http.ClientRequest, response: http.IncomingMessage) {
    this.request = request;
    this.response = response;
    this.status = response.statusCode ?? 0;
    this.headers = response.headers;
    response.setEncoding("utf8");
    response.on("data", (chunk: string) => this.consume(chunk));
    response.on("error", () => {});
  }

  private consume(chunk: string): void {
    this.buffer += chunk;
    let boundary = this.buffer.indexOf("\n\n");
    while (boundary >= 0) {
      const block = this.buffer.slice(0, boundary);
      this.buffer = this.buffer.slice(boundary + 2);
      if (block.length > 0) this.frames.push(parse(block));
      boundary = this.buffer.indexOf("\n\n");
    }
  }

  pause(): void {
    this.response.pause();
  }

  resume(): void {
    this.response.resume();
  }

  close(): void {
    open.delete(this);
    this.request.destroy();
    this.response.destroy();
  }

  eventsOf(type: string): Frame[] {
    return this.frames.filter((frame) => frame.event === type);
  }

  async waitFor(predicate: (frame: Frame) => boolean, what: string, timeoutMs = 2_000): Promise<Frame> {
    await until(() => this.frames.some(predicate), what, timeoutMs);
    const found = this.frames.find(predicate);
    assert.ok(found !== undefined, `expected a frame matching ${what}`);
    return found;
  }

  async waitForType(type: string, count = 1, timeoutMs = 2_000): Promise<void> {
    await until(() => this.eventsOf(type).length >= count, `${count} ${type} event(s)`, timeoutMs);
  }
}

function openStream(pathname = "/api/events/stream", headers: Record<string, string> = {}): Promise<EventClient> {
  return new Promise((resolve, reject) => {
    const request = http.get({ host: "127.0.0.1", port, path: pathname, headers }, (response) => {
      const client = new EventClient(request, response);
      open.add(client);
      resolve(client);
    });
    request.on("error", reject);
    request.setTimeout(0);
  });
}

function requestOnce(method: string, pathname: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: "127.0.0.1", port, path: pathname, method },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          body += chunk;
        });
        response.on("end", () => {
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body });
        });
      },
    );
    request.on("error", reject);
    request.end();
  });
}

async function until(predicate: () => boolean, what: string, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function appended(type: string, payload: Record<string, unknown> = {}): EventRecord {
  return core.appendEvent({ type, actor: "test:events-stream", payload });
}

test("the stream opens with the SSE headers, a retry hint and a comment", async () => {
  deps = baseDeps();
  const client = await openStream();

  const retry = await client.waitFor((frame) => frame.retry !== undefined, "a retry hint");
  const comment = await client.waitFor(
    (frame) => frame.comment !== undefined && frame.comment.startsWith("connected"),
    "the opening comment",
  );

  assert.equal(client.status, 200);
  assert.equal(client.headers["content-type"], "text/event-stream; charset=utf-8");
  assert.equal(client.headers["cache-control"], "no-store");
  assert.equal(retry.retry, 1_500);
  assert.match(comment.comment ?? "", /^connected after id \d+$/);
});

test("an event appended after subscribing arrives with its id and payload", async () => {
  deps = baseDeps();
  const client = await openStream();
  await client.waitFor((frame) => frame.comment !== undefined, "the opening comment");

  const stored = appended("test.stream.live", { seq: 1 });
  const frame = await client.waitFor((candidate) => candidate.id === stored.id, "the new event");

  assert.equal(frame.event, "test.stream.live");
  const data = frame.data as EventRecord;
  assert.equal(data.id, stored.id);
  assert.deepEqual(data.payload, { seq: 1 });
});

test("Last-Event-ID replays only the newer rows and then goes live", async () => {
  deps = baseDeps();
  const first = appended("test.stream.replay", { seq: 1 });
  const second = appended("test.stream.replay", { seq: 2 });
  const third = appended("test.stream.replay", { seq: 3 });

  const client = await openStream("/api/events/stream", {
    "last-event-id": String(first.id),
  });
  await client.waitForType("test.stream.replay", 2);

  const ids = client.eventsOf("test.stream.replay").map((frame) => frame.id);
  assert.deepEqual(ids, [second.id, third.id]);

  const fourth = appended("test.stream.replay", { seq: 4 });
  await client.waitForType("test.stream.replay", 3);
  assert.deepEqual(
    client.eventsOf("test.stream.replay").map((frame) => frame.id),
    [second.id, third.id, fourth.id],
  );
});

test("?afterId= is the same cursor, and the header wins when both are sent", async () => {
  deps = baseDeps();
  const first = appended("test.stream.header", { seq: 1 });
  const second = appended("test.stream.header", { seq: 2 });
  const third = appended("test.stream.header", { seq: 3 });

  const byQuery = await openStream(`/api/events/stream?afterId=${first.id}`);
  await byQuery.waitForType("test.stream.header", 2);
  assert.deepEqual(
    byQuery.eventsOf("test.stream.header").map((frame) => frame.id),
    [second.id, third.id],
  );

  const byHeader = await openStream(`/api/events/stream?afterId=${first.id}`, {
    "last-event-id": String(second.id),
  });
  await byHeader.waitForType("test.stream.header", 1);
  assert.deepEqual(
    byHeader.eventsOf("test.stream.header").map((frame) => frame.id),
    [third.id],
  );
});

test("a fresh connection starts at the tail instead of replaying history", async () => {
  deps = baseDeps();
  const old = [
    appended("test.stream.history", { seq: 1 }),
    appended("test.stream.history", { seq: 2 }),
    appended("test.stream.history", { seq: 3 }),
  ];

  const client = await openStream();
  await client.waitFor((frame) => frame.comment !== undefined, "the opening comment");
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(client.eventsOf("test.stream.history"), []);

  const fresh = appended("test.stream.history", { seq: 4 });
  await client.waitForType("test.stream.history", 1);
  const ids = client.eventsOf("test.stream.history").map((frame) => frame.id);
  assert.deepEqual(ids, [fresh.id]);
  assert.ok(old.every((event) => !ids.includes(event.id)));
});

test("a heartbeat comment arrives within the interval", async () => {
  deps = baseDeps({ heartbeatMs: 60 });
  const client = await openStream();

  const beat = await client.waitFor(
    (frame) => frame.comment !== undefined && frame.comment.startsWith("heartbeat"),
    "a heartbeat comment",
    1_500,
  );
  assert.match(beat.comment ?? "", /^heartbeat \d{4}-\d{2}-\d{2}T/);
});

test("a closed connection leaves the registry", async () => {
  deps = baseDeps();
  const clients = [await openStream(), await openStream(), await openStream()];
  await until(() => stream.eventStreamClientCount() === 3, "three registered streams");

  for (const client of clients) client.close();
  await until(() => stream.eventStreamClientCount() === 0, "the registry to drain", 2_000);

  // A second cycle proves the first close did not just latch a counter.
  const again = await openStream();
  await until(() => stream.eventStreamClientCount() === 1, "one registered stream again");
  again.close();
  await until(() => stream.eventStreamClientCount() === 0, "the registry to drain again", 2_000);
});

test("a slow reader is bounded and receives a dropped marker", async () => {
  deps = baseDeps({ maxPendingEvents: 2, pollMs: 20 });
  const client = await openStream();
  await client.waitFor((frame) => frame.comment !== undefined, "the opening comment");

  client.pause();
  const blob = "x".repeat(4 * 1024);
  for (let index = 0; index < 12; index += 1) {
    appended("test.stream.slow", { seq: index, blob });
  }

  await new Promise((resolve) => setTimeout(resolve, 300));
  client.resume();

  const dropped = await client.waitFor((frame) => frame.event === "dropped", "a dropped marker");
  const delivered = client.eventsOf("test.stream.slow").length;
  const skipped = (dropped.data as { skipped: number }).skipped;

  assert.equal(delivered, 2);
  assert.equal(skipped, 10);
  assert.equal(delivered + skipped, 12);
});

test("a page the reader cannot reach back to is reported as a gap", async () => {
  deps = baseDeps({
    read: (afterId: number): readonly EventRecord[] => [
      {
        id: afterId + 10,
        at: new Date().toISOString(),
        type: "test.stream.gap",
        actor: "test:events-stream",
        mediaType: null,
        subjectKind: null,
        subjectId: null,
        runId: null,
        payload: {},
      },
    ],
  });

  const client = await openStream("/api/events/stream?afterId=5");
  const gap = await client.waitFor((frame) => frame.event === "gap", "a gap marker");
  assert.deepEqual(gap.data, { from: 6, to: 14 });
});

test("a non-GET is refused with 405 and the allowed verb", async () => {
  deps = baseDeps();
  const reply = await requestOnce("POST", "/api/events/stream");
  assert.equal(reply.status, 405);
  assert.equal(reply.headers["allow"], "GET");
});

test("another path is not handled here", async () => {
  deps = baseDeps();
  const reply = await requestOnce("GET", "/api/not-the-stream");
  assert.equal(reply.status, 404);
});

test("a malformed afterId is a client error, not a stream", async () => {
  deps = baseDeps();
  const reply = await requestOnce("GET", "/api/events/stream?afterId=soon");
  assert.equal(reply.status, 400);
});
