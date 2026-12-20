/**
 * The event-stream ticket: issue, spend, expire — and the guard standing aside
 * for exactly one request.
 *
 * `app.ts` belongs to another workstream, so this file builds the same two-line
 * composition the app will: the ticket router first, then the blanket guard
 * with `ticketAdmitsStream` in front of it. That is the point of the test — not
 * that the store has a `Map`, but that the composition admits a browser's
 * `EventSource` with a ticket, refuses it with a spent or expired one, and
 * leaves the no-auth path exactly as it was.
 *
 * No network and no database: the authority is a fake token checker, the clock
 * is a number, and the response is a class. The real `TokenStore` is covered by
 * the core and token suites.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Logger } from "@freebootarr/core";
import { createAuth, type TokenAuthority } from "../src/auth.js";
import {
  createEventsTicketStore,
  handleEventsTicket,
  ticketAdmitsStream,
  type EventsTicketStore,
} from "../src/events/ticket.js";
import { EVENTS_STREAM_PATH } from "../src/events/stream.js";

const TTL_MS = 60_000;

/** Obvious dummy: valid shape, issued by nobody. */
const READ_TOKEN = `fbk_00000000000a_${"0".repeat(43)}`;
const WRITE_TOKEN = `fbk_00000000000b_${"1".repeat(43)}`;

interface Recorded {
  readonly message: string;
  readonly context?: Record<string, unknown>;
}

function makeLogger(records: Recorded[]): Logger {
  const record = (message: string, context?: Record<string, unknown>): void => {
    records.push({ message, ...(context === undefined ? {} : { context }) });
  };
  const logger: Logger = {
    module: "events-ticket.test",
    trace: record,
    debug: record,
    info: record,
    warn: record,
    error: record,
    fatal: record,
    child: () => logger,
    logError: () => undefined,
  };
  return logger;
}

/** `read` can act as a reader; `write` implies everything `read` does. */
const authority: TokenAuthority = {
  authorize(presented: string, required?: string, _method = "GET") {
    const reader = {
      id: "tok-read",
      name: "reader",
      prefix: "fbk_0000000000bb",
      scopes: ["read"] as const,
    };
    if (presented === READ_TOKEN) {
      return required === undefined || required === "read"
        ? { ok: true, token: reader }
        : { ok: false, reason: "scope" };
    }
    if (presented === WRITE_TOKEN) {
      return {
        ok: true,
        token: {
          id: "tok-write",
          name: "writer",
          prefix: "fbk_0000000000cc",
          scopes: ["read", "write"] as const,
        },
      };
    }
    // A minted ticket presented as a bearer lands here: it is not a token.
    return { ok: false, reason: "unknown" };
  },
};

class FakeResponse {
  statusCode = 0;
  headers: Record<string, string> = {};
  payload = "";

  writeHead(status: number, headers: Record<string, string>): this {
    this.statusCode = status;
    this.headers = { ...headers };
    return this;
  }

  setHeader(name: string, value: string): this {
    this.headers[name] = value;
    return this;
  }

  end(chunk?: string | Buffer): this {
    this.payload = chunk === undefined ? "" : String(chunk);
    return this;
  }
}

function requestFor(method: string, route: string, headers: Record<string, string> = {}): IncomingMessage {
  const request = Readable.from([]);
  Object.assign(request, { method, url: route, headers });
  return request as unknown as IncomingMessage;
}

interface Harness {
  readonly tickets: EventsTicketStore;
  readonly auth: ReturnType<typeof createAuth>;
  readonly enabled: boolean;
  readonly records: Recorded[];
  /** Moves the store's clock; the guard has no clock of its own. */
  advance(ms: number): void;
  close(): void;
}

function harness(enabled: boolean): Harness {
  const records: Recorded[] = [];
  const logger = makeLogger(records);
  let nowMs = Date.parse("2026-12-04T12:00:00.000Z");
  const tickets = createEventsTicketStore({ ttlMs: TTL_MS, clock: () => nowMs, logger });
  const auth = createAuth({ authority, enabled, logger });
  return {
    tickets,
    auth,
    enabled,
    records,
    advance(ms: number) {
      nowMs += ms;
    },
    close() {
      // `createAuth` logs one startup line through the injected logger and owns
      // no timer of its own; there is nothing to release beyond the logger.
    },
  };
}

type Outcome =
  | { readonly kind: "ticket"; readonly status: number; readonly body: Record<string, unknown> }
  | { readonly kind: "ticket-refused"; readonly status: number; readonly body: Record<string, unknown> }
  | { readonly kind: "guarded"; readonly status: number; readonly body: Record<string, unknown> }
  | { readonly kind: "stream"; readonly query: string }
  | { readonly kind: "not-found" };

/**
 * `app.ts`'s routing, reduced to the parts this group adds: the ticket router
 * before the guard, the guard with the stream exception, and a stub for the
 * real stream so no SSE connection is opened.
 */
async function dispatch(
  context: Harness,
  method: string,
  route: string,
  headers: Record<string, string> = {},
): Promise<Outcome> {
  const url = new URL(route, "http://localhost");
  const path = url.pathname;
  const request = requestFor(method, route, headers);
  const response = new FakeResponse();
  const res = response as unknown as ServerResponse;

  if (
    handleEventsTicket(request, res, url, path, method, {
      tickets: context.tickets,
      auth: context.auth,
    })
  ) {
    const body =
      response.payload === "" ? {} : (JSON.parse(response.payload) as Record<string, unknown>);
    return response.statusCode === 201
      ? { kind: "ticket", status: response.statusCode, body }
      : { kind: "ticket-refused", status: response.statusCode, body };
  }

  // The app's two lines, in the app's order.
  if (
    path.startsWith("/api/") &&
    !ticketAdmitsStream(context.tickets, url, path, method, context.enabled)
  ) {
    const scope = method === "GET" || method === "HEAD" ? "read" : "write";
    if (!context.auth.guard(request, res, url, scope)) {
      return {
        kind: "guarded",
        status: response.statusCode,
        body: response.payload === "" ? {} : (JSON.parse(response.payload) as Record<string, unknown>),
      };
    }
  }

  if (path === EVENTS_STREAM_PATH && method === "GET") {
    return { kind: "stream", query: url.search };
  }

  return { kind: "not-found" };
}

async function mint(context: Harness, headers: Record<string, string> = { authorization: `Bearer ${READ_TOKEN}` }): Promise<string> {
  const outcome = await dispatch(context, "POST", "/api/events/ticket", headers);
  assert.equal(outcome.kind, "ticket");
  if (outcome.kind !== "ticket") throw new Error("unreachable");
  assert.equal(outcome.status, 201);
  const ticket = outcome.body.ticket;
  assert.equal(typeof ticket, "string");
  return ticket as string;
}

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

test("a minted ticket redeems once and is unknown afterwards", () => {
  const context = harness(true);
  const issued = context.tickets.mint();
  assert.equal(typeof issued.ticket, "string");
  assert.ok(issued.ticket.length >= 32, "a ticket must carry real entropy");
  assert.ok(Date.parse(issued.expiresAt) > Date.parse("2026-12-04T12:00:00.000Z"));

  assert.deepEqual(context.tickets.redeem(issued.ticket), { ok: true });
  assert.deepEqual(context.tickets.redeem(issued.ticket), { ok: false, reason: "unknown" });
  context.close();
});

test("a ticket expires, and expiry removes it rather than leaving it to rot", () => {
  const context = harness(true);
  const issued = context.tickets.mint();
  assert.equal(context.tickets.liveCount(), 1);

  context.advance(TTL_MS + 1);
  assert.deepEqual(context.tickets.redeem(issued.ticket), { ok: false, reason: "expired" });
  assert.equal(context.tickets.liveCount(), 0);
  context.close();
});

test("an absent or invented ticket is refused without being confused with a token", () => {
  const context = harness(true);
  assert.deepEqual(context.tickets.redeem(null), { ok: false, reason: "missing" });
  assert.deepEqual(context.tickets.redeem(""), { ok: false, reason: "missing" });
  assert.deepEqual(context.tickets.redeem("not-a-ticket"), { ok: false, reason: "unknown" });
  context.close();
});

test("with auth on, the ticket route refuses an anonymous caller and mints nothing", async () => {
  const context = harness(true);
  const outcome = await dispatch(context, "POST", "/api/events/ticket");

  assert.equal(outcome.kind, "ticket-refused");
  if (outcome.kind !== "ticket-refused") return;
  assert.equal(outcome.status, 401);
  assert.equal(outcome.body.ticket, undefined);
  assert.equal(
    (outcome.body.error as { message?: string } | undefined)?.message,
    "unauthorized; a valid API token is required",
  );
  assert.equal(context.tickets.liveCount(), 0, "a refused caller must not consume or create a ticket");
  context.close();
});

test("a read token may mint; the answer carries the ticket and its deadline, never the token", async () => {
  const context = harness(true);
  const outcome = await dispatch(context, "POST", "/api/events/ticket", bearer(READ_TOKEN));

  assert.equal(outcome.kind, "ticket");
  if (outcome.kind !== "ticket") return;
  assert.equal(outcome.status, 201);
  assert.deepEqual(Object.keys(outcome.body).sort(), ["expiresAt", "ticket"]);
  assert.equal(typeof outcome.body.ticket, "string");
  assert.equal(typeof outcome.body.expiresAt, "string");
  assert.equal(
    context.tickets.liveCount(),
    1,
    "the route's store is the one the stream redeems against",
  );
  context.close();
});

test("a ticket is not a token: presenting one as a bearer is refused", async () => {
  const context = harness(true);
  const ticket = await mint(context);

  const asToken = await dispatch(context, "GET", "/api/events", bearer(ticket));
  assert.equal(asToken.kind, "guarded");
  if (asToken.kind !== "guarded") return;
  assert.equal(asToken.status, 401, "a ticket must not authenticate the JSON API");
  context.close();
});

test("with auth on, the stream needs a ticket and a ticket lets exactly one connection through", async () => {
  const context = harness(true);

  const anonymous = await dispatch(context, "GET", EVENTS_STREAM_PATH);
  assert.equal(anonymous.kind, "guarded");
  if (anonymous.kind !== "guarded") return;
  assert.equal(anonymous.status, 401);

  const ticket = await mint(context);
  const first = await dispatch(context, "GET", `${EVENTS_STREAM_PATH}?ticket=${encodeURIComponent(ticket)}`);
  assert.equal(first.kind, "stream");
  if (first.kind === "stream") assert.match(first.query, /ticket=/);

  // The same URL again is a spent ticket, and the guard refuses it.
  const second = await dispatch(context, "GET", `${EVENTS_STREAM_PATH}?ticket=${encodeURIComponent(ticket)}`);
  assert.equal(second.kind, "guarded");
  if (second.kind !== "guarded") return;
  assert.equal(second.status, 401);
  context.close();
});

test("an expired ticket is refused by the guard, not passed to the stream", async () => {
  const context = harness(true);
  const ticket = await mint(context);
  context.advance(TTL_MS + 1);

  const outcome = await dispatch(context, "GET", `${EVENTS_STREAM_PATH}?ticket=${encodeURIComponent(ticket)}`);
  assert.equal(outcome.kind, "guarded");
  if (outcome.kind !== "guarded") return;
  assert.equal(outcome.status, 401);
  context.close();
});

test("a ticket on any other route is not an exemption", async () => {
  const context = harness(true);
  const ticket = await mint(context);

  const onEvents = await dispatch(context, "GET", `/api/events?ticket=${encodeURIComponent(ticket)}`);
  assert.equal(onEvents.kind, "guarded", "tickets must not unlock the JSON feed");

  // The mint above was not spent by a different path, only by the stream.
  const stream = await dispatch(context, "GET", `${EVENTS_STREAM_PATH}?ticket=${encodeURIComponent(ticket)}`);
  assert.equal(stream.kind, "stream");
  context.close();
});

test("with auth off, the stream still opens with no ticket and the ticket route still answers", async () => {
  const context = harness(false);

  const stream = await dispatch(context, "GET", EVENTS_STREAM_PATH);
  assert.equal(stream.kind, "stream", "the loopback default must not need a ticket");

  const issued = await dispatch(context, "POST", "/api/events/ticket");
  assert.equal(issued.kind, "ticket");
  if (issued.kind !== "ticket") return;
  assert.equal(issued.status, 201, "the route answers in both modes so the page has one path");

  // With the guard off nothing is spent: the stream admits, and the ticket the
  // page minted is still redeemable if the switch is turned on later.
  assert.equal(
    ticketAdmitsStream(context.tickets, new URL("http://localhost/api/events/stream"), EVENTS_STREAM_PATH, "GET", false),
    false,
  );
  assert.equal(context.tickets.liveCount(), 1);
  context.close();
});

test("no log record ever carries a ticket value", async () => {
  const context = harness(true);
  const ticket = await mint(context);
  await dispatch(context, "GET", `${EVENTS_STREAM_PATH}?ticket=${encodeURIComponent(ticket)}`);
  await dispatch(context, "GET", `${EVENTS_STREAM_PATH}?ticket=${encodeURIComponent(ticket)}`);
  context.tickets.redeem(ticket);

  const serialized = JSON.stringify(context.records);
  assert.equal(serialized.includes(ticket), false, "a ticket value must never reach a log");
  assert.equal(serialized.includes(READ_TOKEN), false, "nor must the token that minted it");
  context.close();
});
