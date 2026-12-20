/**
 * The event stream, behind the guard.
 *
 * `EventSource` cannot send an `Authorization` header, so the browser exchanges
 * its token for a single-use ticket and puts that in the query string. The two
 * facts worth pinning are the ones that make that safe rather than merely
 * convenient:
 *
 * 1. Without a ticket the guarded stream refuses — the exception is the ticket,
 *    not the path.
 * 2. A ticket is spent on redemption, so a URL that leaks into a log or a
 *    `Referer` header cannot be replayed.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-events-ticket-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;
process.env.FREEBOOTARR_SKIP_MIGRATIONS = "0";

type Core = typeof import("@freebootarr/core");

let core: Core;
let server: http.Server;
let base: string;
let readToken: string;

before(async () => {
  core = await import("@freebootarr/core");
  core.migrate();

  const enabled = core.writeSettings([{ key: "auth.enabled", value: true }], "test:stream");
  assert.equal(enabled.ok, true, "could not enable auth for the test");

  const store = new core.TokenStore();
  readToken = store.create({ name: "streamer", scopes: ["read"] }, "test:stream").secret;

  const { createApp } = await import("../src/app.js");
  const app = createApp({ uiDir: null });
  server = http.createServer((request, response) => {
    void app(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  core.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

async function mint(ticketToken: string | null): Promise<{ status: number; ticket?: string }> {
  const headers: Record<string, string> = {};
  if (ticketToken !== null) headers.authorization = `Bearer ${ticketToken}`;
  const response = await fetch(`${base}/api/events/ticket`, { method: "POST", headers });
  const body = (await response.json()) as { ticket?: string };
  if (body.ticket === undefined) return { status: response.status };
  return { status: response.status, ticket: body.ticket };
}

/**
 * Open the stream and read only its opening frames, then hang up. The stream is
 * infinite by design, so a test that awaited the whole response would hang.
 */
async function openStream(query: string): Promise<{ status: number; type: string; body: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3_000);

  try {
    const response = await fetch(`${base}/api/events/stream${query}`, {
      signal: controller.signal,
      headers: { accept: "text/event-stream" },
    });
    const type = response.headers.get("content-type") ?? "";

    if (response.status !== 200 || response.body === null) {
      return { status: response.status, type, body: "" };
    }

    const reader = response.body.getReader();
    let body = "";
    // The first frames arrive immediately: a `retry:` line and a heartbeat.
    while (body.length < 200) {
      const chunk = await reader.read();
      if (chunk.done) break;
      body += new TextDecoder().decode(chunk.value);
      if (body.includes("retry:")) break;
    }
    await reader.cancel();
    return { status: response.status, type, body };
  } finally {
    clearTimeout(timer);
  }
}

test("a guarded stream refuses a request with neither a token nor a ticket", async () => {
  const { status } = await openStream("");
  assert.equal(status, 401);
});

test("a read-only token may mint a ticket, because a stream is a read", async () => {
  const { status, ticket } = await mint(readToken);
  assert.equal(status, 201);
  assert.equal(typeof ticket, "string");
  assert.ok((ticket ?? "").length > 20);
});

test("minting a ticket without a token is refused", async () => {
  const { status } = await mint(null);
  assert.equal(status, 401);
});

test("a ticket opens the stream, and the same ticket cannot be replayed", async () => {
  const first = await mint(readToken);
  assert.equal(first.status, 201);
  const ticket = first.ticket ?? "";
  assert.ok(ticket.length > 0);

  const opened = await openStream(`?ticket=${encodeURIComponent(ticket)}`);
  assert.equal(opened.status, 200, `expected the ticket to open the stream, got ${opened.status}`);
  assert.match(opened.type, /text\/event-stream/);
  assert.match(opened.body, /retry:/);

  // Spent on the first redemption: the guard runs again and finds no credential.
  const replayed = await openStream(`?ticket=${encodeURIComponent(ticket)}`);
  assert.equal(replayed.status, 401);
});
