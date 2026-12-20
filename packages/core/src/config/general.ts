import { zoneOf, textOf, num } from "./spec.js";

/**
 * How the instance presents itself. These are the knobs that change the
 * service's identity rather than what it decides, and they are settings
 * because a deployment names itself; none of them has a runtime effect yet.
 */
export const general = Object.freeze({
  instanceName: textOf(
    "general.instance_name",
    "Freebootarr",
    "The name this instance shows in its own UI and, later, in notifications.",
  ),
  baseUrl: textOf(
    "general.base_url",
    "",
    "The external URL this instance is reached at, for links in future notifications. Blank means 'not configured'.",
    true,
  ),
  timezone: zoneOf(
    "general.timezone",
    "UTC",
    "IANA time zone used for display. Scheduling stays UTC; a display value the runtime cannot parse is refused when it is read.",
  ),
});

/** Every outbound request, without exception. */
export const http = Object.freeze({
  timeoutMs: num(null, 30_000, 1_000, 300_000, "Hard ceiling on one HTTP exchange."),
  retries: num(null, 2, 0, 10, "Retries for an idempotent read. A grab is never retried here."),
  backoffBaseMs: num(null, 500, 50, 60_000, "First backoff step."),
  backoffMaxMs: num(null, 15_000, 500, 600_000, "Cap on the exponential backoff."),
  jitterRatio: num(
    null,
    0.2,
    0,
    1,
    "Fraction of the delay randomised so retries do not synchronise.",
  ),
  maxRedirects: num(null, 3, 0, 10, "A tracker that redirects more is broken, not slow."),
  /**
   * Below this, a response is sent as-is.
   *
   * Compression trades framing overhead and CPU for bytes; under a kilobyte
   * the overhead is larger than the saving, and every error body would pay
   * it. The UI's own chunks and the larger API reads are far above it.
   */
  compressMinBytes: num(
    null,
    1_024,
    0,
    1024 * 1024,
    "Responses smaller than this are not compressed.",
    "megabytes",
  ),
  maxXmlBytes: num(
    null,
    2 * 1024 * 1024,
    1_024,
    64 * 1024 * 1024,
    "Cap on a feed or caps document.",
  ),
  /**
   * Cap on one cover-art image. An image is a payload, not JSON, but it is
   * also the one outbound read that exists only to be shown — so it is its own
   * bound rather than a share of `maxPayloadBytes`, which is sized for a
   * torrent.
   */
  maxImageBytes: num(
    null,
    2 * 1024 * 1024,
    1_024,
    32 * 1024 * 1024,
    "Cap on a cover-art image fetched from a provider.",
  ),
  maxPayloadBytes: num(
    null,
    16 * 1024 * 1024,
    1_024,
    512 * 1024 * 1024,
    "Cap on a torrent or NZB payload.",
  ),
  maxJsonBytes: num(
    null,
    2 * 1024 * 1024,
    1_024,
    64 * 1024 * 1024,
    "Cap on a JSON body from a client or provider API. Deliberately much smaller than a payload: JSON parses into an object graph many times its own size, so a 16 MiB page can become hundreds of MiB of rows.",
  ),
  userAgentProduct: textOf(
    null,
    "Freebootarr/0.1",
    "Product token every provider sees. Providers reject requests without one.",
  ),
  /**
   * The inbound counterpart of the caps above: how large a request body the
   * listener will read. Not operator-editable, because it is a bound on what
   * this process will allocate for one client rather than a preference — and
   * because every route's body is JSON that parses into an object graph many
   * times its own size, so the number belongs beside `maxJsonBytes`, not in a
   * settings page.
   */
  maxRequestBytes: num(
    null,
    1024 * 1024,
    4 * 1024,
    64 * 1024 * 1024,
    "Cap on an inbound request body.",
  ),
});

/**
 * How large a page one of our own list routes will serve.
 *
 * These are not the remote APIs' limits — those belong beside the adapter that
 * speaks them, because someone else's protocol is their contract — and they
 * are not preferences, so neither carries a settings key. They are the ceiling
 * every `limit` parameter is clamped to, and they exist here because three
 * modules declaring their own `MAX_LIMIT = 1000` is how one route ends up
 * accepting a page size another refuses.
 */
export const list = Object.freeze({
  maxLimit: num(null, 1_000, 1, 100_000, "Largest page one list route accepts.", "count"),
  defaultLimit: num(null, 100, 1, 10_000, "Page size when a caller names none.", "count"),
});

/** Per-provider pacing, measured rather than guessed. */
export const provider = Object.freeze({
  requestIntervalMs: num(
    null,
    2_000,
    0,
    60_000,
    "Serial spacing for one provider. MusicBrainz: 1.1 s gave 40% 503s, 2.0 s gave none.",
  ),
  cacheTtlMs: num(
    null,
    24 * 60 * 60_000,
    0,
    30 * 24 * 60 * 60_000,
    "How long a resolved entity stays fresh.",
  ),
  /**
   * How long a provider is left alone when it is unwell but did not say.
   *
   * A 5xx with no `Retry-After` is an outage, not an instruction: five minutes
   * is short enough that a blip costs nothing and long enough that a queue of
   * five hundred lookups does not turn one outage into five hundred.
   */
  degradedBlockMs: num(
    null,
    5 * 60_000,
    1_000,
    60 * 60_000,
    "Pause after a provider answers 5xx without a Retry-After.",
  ),
  /**
   * How long a provider is left alone after an address-level refusal.
   *
   * A 403, or a 429 with no header, is the shape of a ban. Longer than a
   * degradation because retrying into it is what lengthens it — and shorter
   * than the day a real ban can last, because a wrong guess here is an outage
   * we inflicted on ourselves.
   */
  blockedBlockMs: num(
    null,
    30 * 60_000,
    60_000,
    24 * 60 * 60_000,
    "Pause after a provider refuses outright (403, or 429 with no Retry-After).",
  ),
  /**
   * How long one provider read may take before it is abandoned.
   *
   * A person is waiting on the other end of most of these: the artist picker,
   * a metadata refresh, a lookup command. The transport's 30 s ceiling is the
   * last line of defence, not a budget a page should ever spend — an
   * unreachable MusicBrainz turned a lookup into a half-minute freeze. Ten
   * seconds is far past a healthy answer and short enough that a broken route
   * reads as broken.
   */
  requestTimeoutMs: num(
    null,
    10_000,
    1_000,
    60_000,
    "Longest one metadata provider read may take before it reports unavailable.",
    "milliseconds",
  ),
});

/**
 * The listener's own bounds. These are socket-level numbers, distinct from
 * `http.*` which governs outbound exchanges: without them Node keeps an idle
 * or slow client's socket open indefinitely, and every open socket is memory
 * and a file descriptor. A dashboard with a live event stream open is exactly
 * the client that makes this matter.
 */
export const listener = Object.freeze({
  requestTimeoutMs: num(
    null,
    30_000,
    1_000,
    600_000,
    "A whole request must complete within this; a slowloris body is cut off.",
  ),
  headersTimeoutMs: num(
    null,
    10_000,
    1_000,
    60_000,
    "Headers must arrive within this, which is what makes a half-open socket cheap.",
  ),
  keepAliveTimeoutMs: num(
    null,
    5_000,
    1_000,
    120_000,
    "How long an idle keep-alive connection is held before it is closed.",
  ),
  maxConnections: num(
    null,
    256,
    8,
    8_192,
    "Refuse new sockets past this rather than exhausting memory and descriptors.",
  ),
  shutdownGraceMs: num(
    null,
    5_000,
    1,
    60_000,
    "How long the listener waits for in-flight jobs and HTTP handlers to drain on shutdown.",
  ),
});

/** Queue depth, so a feed storm cannot exhaust memory. */
export const queue = Object.freeze({
  maxPending: num(null, 10_000, 100, 1_000_000, "Bounded queue; oldest is dropped and counted."),
  maxParallelRequests: num(null, 4, 1, 64, "Outbound requests in flight across all providers."),
});
