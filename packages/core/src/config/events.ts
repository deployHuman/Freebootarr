import { hiddenFromSettings, num } from "./spec.js";

/**
 * The live event feed (`GET /api/events/stream`) and how long its rows are
 * kept.
 *
 * The stream settings are structural and not operator-editable.
 * `retentionDays` is a hidden settings key edited on the Event log pane:
 * the weekly `events-retention` job applies it, and a manual prune on the
 * same pane can cut at an explicit instant or clear the log. `0` keeps every
 * event. Decisions are never pruned.
 *
 * `streamPageSize` is separate from `streamQueueMax` on purpose: the reader
 * answers the newest page after a cursor, so a page smaller than the queue
 * bound cannot be paged forward without skipping rows.
 */
export const events = Object.freeze({
  historyDays: num(null, 120, 1, 3650, "Days to keep completed operational history.", "days"),
  retentionDays: hiddenFromSettings(
    num(
      "events.retention_days",
      120,
      0,
      3_650,
      "Days an event is kept before retention pruning may remove it; 0 keeps every event until a manual prune. Decisions are never pruned.",
      "days",
    ),
  ),
  streamPollMs: num(
    null,
    1_000,
    100,
    60_000,
    "How often the stream checks the event log for rows it has not sent yet.",
  ),
  streamHeartbeatMs: num(
    null,
    15_000,
    1_000,
    300_000,
    "Idle comment interval on the stream. It must be shorter than the proxy's idle timeout, or the connection is dropped between events.",
  ),
  streamQueueMax: num(
    null,
    256,
    1,
    1_000,
    "Events buffered for one slow client. Past this the stream skips events and says how many.",
  ),
  streamPageSize: num(
    null,
    1_000,
    1,
    1_000,
    "Rows one poll reads. It must not exceed the page cap in core/events.ts (1000), or the reader silently truncates and the stream calls the truncation a gap.",
  ),
  streamRetryMs: num(
    null,
    3_000,
    1_000,
    300_000,
    "Reconnect hint sent to an EventSource client. It is a browser default override, not a server-side retry.",
  ),
  ticketTtlMs: num(
    null,
    30_000,
    1_000,
    600_000,
    "How long a stream ticket stays redeemable. Short on purpose: the ticket is a single-use credential that travels in a query string, so it must expire faster than a log would leak it.",
  ),
});
