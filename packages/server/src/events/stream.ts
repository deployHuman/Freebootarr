/**
 * `GET /api/events/stream` — the append-only event feed as Server-Sent Events.
 *
 * The source is `listEvents` on an interval, not an in-process emitter. A
 * pub/sub that only knows about events raised in this process would look
 * correct today, because grabs and settings changes happen here, and would
 * silently miss every row appended by anything else: an importer run from the
 * command line, a second service, a `sqlite3` session. A stream that drops rows
 * quietly is worse than the polling it replaces, so the stream reads the same
 * feed `GET /api/events` reads and never claims to know about an append it did
 * not see. The cost is one indexed read per client per `pollMs`, and that is
 * the trade this module chooses on purpose.
 *
 * Resumability: `Last-Event-ID` (which an `EventSource` resends on every
 * automatic reconnect) or `?afterId=` names the first id the client has not
 * seen, and only rows newer than it are replayed. The header wins when both are
 * present, because the browser's header is the real cursor while a query
 * string frozen into the URL would replay the same window forever. A client
 * with no cursor starts at the tail: it gets live events, not the history it
 * did not ask for, so a fresh connection is never handed the whole log.
 *
 * The reader answers "the newest page after this id", not "the oldest page".
 * That is correct for a live feed and for a reconnect whose gap fits in one
 * page, and it cannot reach further back when it does not. Rather than skip the
 * difference in silence, the stream emits a `gap` event naming the id range it
 * could not read; a client that must backfill past one page needs an ascending
 * read in `core/events.ts` (`beforeId` or an order option), which is the
 * follow-up recorded in the journal.
 *
 * Backpressure: each client buffers at most `maxPendingEvents` frames. A reader
 * slower than the feed is not allowed to grow this process, so rows past the
 * bound are counted and skipped, and the next frame written is a `dropped`
 * event naming how many were skipped. That frame deliberately carries no `id:`
 * — it is a warning, not an acknowledgement. The client's Last-Event-ID stays
 * at the last row it actually received, so a reconnect replays the skipped rows
 * instead of losing them, and `GET /api/events?afterId=` remains the fallback
 * for a client that would rather poll.
 *
 * Cleanup: the heartbeat interval and the poll timeout are both cleared when
 * the response closes or errors, and the client leaves the registry in the same
 * call. A heartbeat timer surviving its client is the classic leak here, so
 * `eventStreamClientCount()` is exported for the test that proves the registry
 * returns to zero.
 *
 * The access logger in `app.ts` writes one line when a response finishes or
 * closes. An SSE response therefore logs once, when the client hangs up — not
 * once per heartbeat, and not while the connection is open.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { listEvents, messageOf, type EventRecord, type Logger } from "@freebootarr/core";
import {
  CACHE_CONTROL_NO_STORE,
  HEADER_CACHE_CONTROL,
  HEADER_CONTENT_TYPE,
  HttpError,
  integerParam,
  requireMethod,
} from "../http.js";

export const EVENTS_STREAM_PATH = "/api/events/stream";

/**
 * Every timing comes from `CONFIG.events`; this module holds no default of its
 * own. `read` and `tail` are injectable so a test can drive the states a real
 * feed reaches only under load, without waiting on one.
 */
export interface EventsStreamDeps {
  /** Read rows with `id > afterId`, oldest first, at most `limit` of them. */
  readonly read?: (afterId: number, limit: number) => readonly EventRecord[];
  /** The id of the newest row, or 0 when the log is empty. */
  readonly tail?: () => number;
  /** `CONFIG.events.streamPollMs` — how often the log is checked. */
  readonly pollMs: number;
  /** `CONFIG.events.streamHeartbeatMs` — idle comment interval. */
  readonly heartbeatMs: number;
  /** `CONFIG.events.streamQueueMax` — per-client backlog bound. */
  readonly maxPendingEvents: number;
  /** `CONFIG.events.streamPageSize` — rows one read asks for. */
  readonly pageSize: number;
  /** `CONFIG.events.streamRetryMs` — reconnect hint sent to the client. */
  readonly retryMs: number;
  readonly logger?: Logger;
}

interface StreamClient {
  readonly response: ServerResponse;
  /** Frames waiting for their turn on the socket. */
  readonly queue: string[];
  /** The highest id this client has been sent or has had skipped for it. */
  cursor: number;
  /** Rows skipped by the queue bound since the last `dropped` frame. */
  skipped: number;
  /** The id range the reader window could not reach, if any. */
  gapFrom: number | null;
  gapTo: number | null;
  closed: boolean;
  awaitingDrain: boolean;
  pollTimer: NodeJS.Timeout | null;
  heartbeatTimer: NodeJS.Timeout | null;
}

const clients = new Set<StreamClient>();

/** Diagnostic: how many streams this process is serving. */
export function eventStreamClientCount(): number {
  return clients.size;
}

/**
 * A row is an **unnamed** frame, so `EventSource` dispatches it as `message`.
 *
 * The frame used to carry `event: <type>`, and `EventSource` dispatches a named
 * frame only to a listener registered for that exact name — there is no wildcard
 * — so the dashboard had to keep a hand-written list of every event type and
 * register one listener per entry. That list could not be derived: `appendEvent`
 * has 26 call sites and several build their type through a helper, so the list
 * drifted the first time anything new was appended and the symptom was a live
 * toggle that silently ignored it.
 *
 * The type is already in the payload, which every consumer parses. Dropping the
 * name deletes the duplication instead of publishing a second copy of it. The
 * control frames (`dropped`, `gap`, `stream-error`) stay named on purpose: a
 * consumer must be able to tell a row from a statement *about* the stream, and
 * three fixed names are a vocabulary rather than a mirror of the event table.
 */
function eventFrame(event: EventRecord): string {
  return `id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`;
}

function droppedFrame(skipped: number): string {
  return `event: dropped\ndata: ${JSON.stringify({ skipped, at: new Date().toISOString() })}\n\n`;
}

function gapFrame(from: number, to: number): string {
  return `event: gap\ndata: ${JSON.stringify({ from, to })}\n\n`;
}

function headerText(value: string | string[] | undefined): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.length > 0) return value[0];
  return undefined;
}

/**
 * The cursor the client asked for, or `undefined` for "start at the tail".
 *
 * A malformed `Last-Event-ID` is ignored rather than rejected: the header is
 * machine state that survives a reconnect, and a 400 would park the client in a
 * retry loop over a value it cannot repair. A malformed `?afterId=` is the
 * caller's own argument and gets a 400 like every other numeric parameter.
 */
function cursorOf(request: IncomingMessage, url: URL): number | undefined {
  const header = headerText(request.headers["last-event-id"]);
  if (header !== undefined) {
    const trimmed = header.trim();
    if (/^\d+$/.test(trimmed)) return Number(trimmed);
  }

  const query = integerParam(url, "afterId");
  if (query === undefined) return undefined;
  if (query < 0) throw new HttpError(400, "afterId must not be negative");
  return query;
}

function cleanup(client: StreamClient): void {
  if (client.closed) return;
  client.closed = true;

  if (client.pollTimer !== null) clearTimeout(client.pollTimer);
  if (client.heartbeatTimer !== null) clearInterval(client.heartbeatTimer);
  client.pollTimer = null;
  client.heartbeatTimer = null;
  client.queue.length = 0;
  clients.delete(client);
}

function writeFrame(client: StreamClient, frame: string): boolean {
  if (client.closed || client.response.writableEnded) return false;
  return client.response.write(frame);
}

/** `write` returning false means "queued but above the high-water mark". */
function waitForDrain(client: StreamClient): void {
  client.awaitingDrain = true;
  client.response.once("drain", () => {
    client.awaitingDrain = false;
    flush(client);
  });
}

/**
 * Drains the queued events, then the summaries that describe what did not fit.
 * The order is the chronology: rows that were delivered, then the count of the
 * ones skipped behind them and the range the reader could not reach. Both
 * summaries are state rather than frames, so a stalled client cannot grow the
 * process by accumulating one marker per poll.
 */
function flush(client: StreamClient): void {
  if (client.closed || client.awaitingDrain) return;

  while (client.queue.length > 0) {
    const frame = client.queue.shift();
    if (frame === undefined) break;
    if (!writeFrame(client, frame)) {
      waitForDrain(client);
      return;
    }
  }

  if (client.gapFrom !== null && client.gapTo !== null) {
    const from = client.gapFrom;
    const to = client.gapTo;
    client.gapFrom = null;
    client.gapTo = null;
    if (!writeFrame(client, gapFrame(from, to))) {
      waitForDrain(client);
      return;
    }
  }

  if (client.skipped > 0) {
    const skipped = client.skipped;
    client.skipped = 0;
    if (!writeFrame(client, droppedFrame(skipped))) waitForDrain(client);
  }
}

function closeWithError(client: StreamClient, deps: EventsStreamDeps, error: unknown): void {
  deps.logger?.error("the event stream could not read the log", {
    reason: messageOf(error),
  });
  if (!client.closed && !client.response.writableEnded) {
    // Tell the client why, then end: a stream that keeps the socket open
    // after losing its source looks alive while it is not.
    client.response.write(
      `event: stream-error\ndata: ${JSON.stringify({
        message: "the event log could not be read; reconnect or poll /api/events",
      })}\n\n`,
    );
    client.response.end();
  }
  cleanup(client);
}

/**
 * One poll: read a page past the cursor, enqueue what fits, count the rest,
 * then schedule the next read. `setTimeout` rather than `setInterval` so a slow
 * database cannot stack two polls on the same cursor.
 */
function pump(client: StreamClient, deps: EventsStreamDeps): void {
  client.pollTimer = null;
  if (client.closed) return;

  const before = client.cursor;
  let page: readonly EventRecord[];
  try {
    page = (deps.read ?? defaultRead)(before, deps.pageSize);
  } catch (error) {
    closeWithError(client, deps, error);
    return;
  }

  const oldest = page[0]?.id;
  if (oldest !== undefined && oldest > before + 1) {
    // The reader answers the newest page, so the rows between the cursor and
    // this page exist and were not read. Say so; never pretend they were sent.
    const from = client.gapFrom === null ? before + 1 : Math.min(client.gapFrom, before + 1);
    const to = client.gapTo === null ? oldest - 1 : Math.max(client.gapTo, oldest - 1);
    client.gapFrom = from;
    client.gapTo = to;
  }

  for (const event of page) {
    if (event.id <= client.cursor) continue;
    client.cursor = event.id;
    if (client.queue.length >= deps.maxPendingEvents) {
      client.skipped += 1;
      continue;
    }
    client.queue.push(eventFrame(event));
  }

  flush(client);
  if (!client.closed) client.pollTimer = setTimeout(() => pump(client, deps), deps.pollMs);
}

function defaultRead(afterId: number, limit: number): readonly EventRecord[] {
  // `listEvents` answers newest first; a stream has to deliver oldest first.
  return listEvents({ afterId, limit }).slice().reverse();
}

function defaultTail(): number {
  return listEvents({ limit: 1 })[0]?.id ?? 0;
}

export async function handleEventsStream(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  _method: string,
  deps: EventsStreamDeps,
): Promise<boolean> {
  if (path !== EVENTS_STREAM_PATH) return false;
  // The helper writes the 405 and its `allow` header; returning true means the
  // path was ours either way.
  if (!requireMethod(request, response, ["GET"])) return true;

  const requested = cursorOf(request, url);
  const start = requested ?? (deps.tail ?? defaultTail)();

  response.writeHead(200, {
    [HEADER_CONTENT_TYPE]: "text/event-stream; charset=utf-8",
    [HEADER_CACHE_CONTROL]: CACHE_CONTROL_NO_STORE,
    connection: "keep-alive",
    // nginx buffers a proxied response unless it is told not to, and a buffered
    // SSE stream arrives in one lump when it finally ends.
    "x-accel-buffering": "no",
  });

  const client: StreamClient = {
    response,
    queue: [],
    cursor: start,
    skipped: 0,
    gapFrom: null,
    gapTo: null,
    closed: false,
    awaitingDrain: false,
    pollTimer: null,
    heartbeatTimer: null,
  };
  clients.add(client);

  // `close` covers a client that hung up and a socket the server destroyed;
  // `error` covers a write failure. Both end in the same cleanup, and the guard
  // in `cleanup` makes the second one a no-op.
  response.once("close", () => cleanup(client));
  response.once("error", () => cleanup(client));

  writeFrame(client, `retry: ${deps.retryMs}\n\n`);
  writeFrame(client, `: connected after id ${start}\n\n`);

  client.heartbeatTimer = setInterval(() => {
    // While the socket is above its high-water mark the client is the slow
    // party; queuing heartbeats behind its backlog would grow the process.
    if (client.closed || client.awaitingDrain) return;
    // A comment is a handful of bytes; it is still written while the reader is
    // paused, because a proxy has to see traffic to keep the connection.
    writeFrame(client, `: heartbeat ${new Date().toISOString()}\n\n`);
  }, deps.heartbeatMs);

  pump(client, deps);
  return true;
}
