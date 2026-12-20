/**
 * The event dispatcher: one webhook, one durable cursor, no silent drops.
 *
 * The event stream is the product record, so notifications are a *reader* of it,
 * never a second log. Every poll reads the rows after the stored cursor in id
 * order, posts the ones the subscription names, and moves the cursor past an
 * event only once that event is either delivered or recorded as undelivered.
 * That is rule 3 (rejections are recorded) applied to delivery: a webhook that
 * answers 500 produces a `notifications.delivery_failed` event with the reason
 * and the event id, and the cursor still moves, because one poison event that
 * blocks the queue forever is a silent outage wearing a queue's clothes.
 *
 * ## The off state does not advance the cursor
 *
 * With `notifications.webhook_url` blank, or `notifications.events` empty, this
 * module returns a no-op and leaves the cursor where it is. The alternative —
 * skipping ahead so "off" costs nothing — silently discards history: an operator
 * who enables notifications tomorrow would begin after everything they were not
 * told, with no record that anything was skipped. The stream is permanent and a
 * poll delivers at most one page, so a backlog drains over a few ticks and the
 * status route reports how many events are waiting. Nothing is delivered, nothing
 * is recorded, and the reason is returned rather than logged and forgotten.
 *
 * ## What a failure means
 *
 * The shared HTTP client owns the timeout, the retry policy and the backoff; a
 * POST is marked retryable here because a webhook is at-least-once by nature and
 * a duplicate the receiver can dedupe (the envelope carries the event id) is
 * better than an outage nobody hears about. A failure after those retries is
 * recorded and the run stops: the page is abandoned rather than hammering a dead
 * endpoint for every remaining row, and the next tick starts after the failure.
 *
 * A caller abort is not a delivery failure. The job scheduler aborts a timed-out
 * attempt, and treating that as "undelivered" would advance past an event whose
 * POST may still have landed. The abort is rethrown so the cursor stays put and
 * the next run retries.
 *
 * ## Not in scope
 *
 * Exactly one endpoint is a leaf (`notifications.webhook_url`). Several
 * endpoints would be a collection with its own storage decision, so a second
 * target — and per-event formatting, headers or a retry budget — is deliberately
 * absent. `general.base_url` and `general.timezone` are ready for a richer
 * payload and are not used yet.
 */

import { CONFIG } from "../config/index.js";
import { EVENT_TYPE } from "../events/types.js";
import type { NewEvent } from "../events/stream.js";
import { createHttpClient } from "../http/client.js";
import { isRecord } from "../json.js";
import type { Logger } from "../logs/logger.js";
import { NOOP_LOGGER } from "../logs/root.js";
import { publicSettingsEventPayload } from "../settings/public.js";
import { messageOf } from "../errors.js";

/**
 * How many events one run may deliver.
 *
 * Not a setting: it is a bound on work per tick, like the retry ceiling, not an
 * operator preference. A backlog is drained one page per poll instead of one
 * poll holding the scheduler for an unbounded time, and every page moves the
 * cursor so progress is visible from the status route.
 */
export const NOTIFICATION_PAGE_SIZE = 50;

/** The envelope version a receiver may branch on. Bumped only for a breaking shape. */
export const NOTIFICATION_ENVELOPE_VERSION = 1;

/** The event type written when a delivery fails. */
export const NOTIFICATION_DELIVERY_FAILED = EVENT_TYPE.notificationsDeliveryFailed;

export interface NotificationConfig {
  /** Blank disables delivery; the cursor stays put and the reason says why. */
  readonly webhookUrl: string;
  /** Event types to deliver. Empty subscribes to nothing. */
  readonly events: readonly string[];
}

/** One event, as the dispatcher reads it from the stream. */
export interface NotificationEvent {
  readonly id: number;
  readonly at: string;
  readonly type: string;
  readonly actor: string;
  readonly payload: Record<string, unknown>;
}

/** The last undelivered event, already scrubbed of the webhook URL. */
export interface NotificationFailure {
  readonly eventId: number;
  readonly at: number;
  readonly reason: string;
}

/** The cursor row, as both the dispatcher and the status route read it. */
export interface NotificationCursorState {
  readonly lastEventId: number;
  /** Epoch ms of the last advance; null means the cursor never moved. */
  readonly updatedAt: number | null;
  readonly delivered: number;
  readonly failed: number;
  readonly lastFailure: NotificationFailure | null;
}

/** One forward step, with the counters it adds. The store refuses a rewind. */
export interface NotificationAdvance {
  readonly lastEventId: number;
  /** Epoch ms of the attempt that produced this step. */
  readonly at: number;
  readonly delivered: number;
  readonly failed: number;
  readonly failure?: NotificationFailure | null;
}

/**
 * The store seam. `SqlNotificationStore` implements it over
 * `notification_cursor` and the `events` table; a test passes an in-memory
 * object and never opens the process database.
 *
 * `listAfter` is ascending by id and filtered to `types`; `countAfter` answers
 * the same filter without materialising rows, which is what the status route
 * reports as the backlog.
 */
export interface NotificationStore {
  read(): NotificationCursorState;
  listAfter(afterId: number, types: readonly string[], limit: number): NotificationEvent[];
  countAfter(afterId: number, types: readonly string[]): number;
  advance(update: NotificationAdvance): void;
}

/** What one POST answered. The route reports the status; the dispatcher ignores it. */
export interface NotificationDelivery {
  readonly status: number;
}

export interface NotificationPostInput {
  readonly url: string;
  /** The serialised envelope; the sender owns no shape of its own. */
  readonly body: string;
  readonly signal?: AbortSignal;
}

export type NotificationPost = (input: NotificationPostInput) => Promise<NotificationDelivery>;

export interface NotificationDispatchDeps {
  readonly store: NotificationStore;
  readonly post: NotificationPost;
  readonly config: NotificationConfig;
  readonly now: () => number;
  /** Appends the `notifications.delivery_failed` event; the shared stream. */
  readonly record: (event: NewEvent) => void;
  readonly signal?: AbortSignal;
  readonly log?: Logger;
}

export interface NotificationDispatchResult {
  readonly configured: boolean;
  readonly delivered: number;
  readonly failed: number;
  /** Events read into this page but not attempted because the run stopped early. */
  readonly skipped: number;
  readonly cursor: number;
  /** Why nothing was attempted; null when the run was configured. */
  readonly reason: string | null;
}

/**
 * Removes the webhook target from an error before it reaches a row, a log line
 * or an API answer.
 *
 * The shared client already refuses to put a query string in its own messages,
 * but a webhook URL routinely carries a token in the *path* too (Discord and
 * Slack both do). So the absolute URL and then its pathname are replaced, and
 * any remaining query or fragment is redacted. The result is capped at the
 * column's bound; a reason is diagnostic, not a payload.
 */
export function scrubNotificationReason(reason: string, webhookUrl: string): string {
  let text = reason;
  try {
    const parsed = new URL(webhookUrl);
    for (const piece of [webhookUrl, `${parsed.origin}${parsed.pathname}`, parsed.pathname]) {
      if (piece.length > 1) text = text.split(piece).join("[webhook]");
    }
  } catch {
    // An invalid URL never reached a socket; the generic redaction below is enough.
  }
  text = text.replace(/\?[^\s"'`]*/g, "?[redacted]").replace(/#[^\s"'`]*/g, "#[redacted]");
  return text.slice(0, 2000);
}

/**
 * The stable JSON envelope. `source` and `version` let a receiver tell this
 * product and this shape apart; `deliveredAt` is when the attempt happened, not
 * when the event was recorded, because a replay is a different delivery.
 */
/** One rejection reason, in the shape the decision record stores it. */
export interface NotificationExplanationReason {
  readonly code: string;
  readonly severity: string;
  readonly message: string;
  readonly source: string | null;
}

/**
 * The explanation an event carries, in one shape for every event type.
 *
 * `decision.recorded` already writes all of this into its payload; grab and
 * import events carry the decision id and their outcome code, and a consumer
 * that wants the full record asks `GET /api/decisions/:id`. Nothing is joined
 * at delivery: the record stays the one home, the envelope is a projection.
 */
export interface NotificationExplanation {
  readonly decisionId: number;
  readonly outcome: string | null;
  readonly gate: string | null;
  readonly reasons: readonly NotificationExplanationReason[];
  readonly score: number | null;
  readonly quality: Record<string, unknown> | null;
  readonly indexerId: string | null;
}

function isExplanationReason(value: unknown): value is NotificationExplanationReason {
  return (
    isRecord(value) &&
    typeof value.code === "string" &&
    typeof value.severity === "string" &&
    typeof value.message === "string" &&
    (value.source === undefined || value.source === null || typeof value.source === "string")
  );
}

/**
 * The explanation block, or null when the event is not about a decision.
 *
 * Additive: the envelope version is unchanged, because a v1 consumer that
 * ignores unknown keys keeps working. A version bump is reserved for a shape
 * that can break one.
 */
export function explanationOf(event: NotificationEvent): NotificationExplanation | null {
  const payload = event.payload;
  const decisionId = payload.decisionId;
  if (typeof decisionId !== "number" || !Number.isSafeInteger(decisionId) || decisionId < 1) {
    return null;
  }

  const reasons = Array.isArray(payload.reasons)
    ? payload.reasons.filter(isExplanationReason).map((reason) => ({ ...reason, source: reason.source ?? null }))
    : [];
  const release = isRecord(payload.release) ? payload.release : null;

  return {
    decisionId,
    outcome: typeof payload.outcome === "string" ? payload.outcome : null,
    gate: typeof payload.gate === "string" ? payload.gate : null,
    reasons,
    score:
      typeof payload.score === "number" && Number.isFinite(payload.score) ? payload.score : null,
    quality: isRecord(payload.quality) ? payload.quality : null,
    indexerId: typeof release?.indexerId === "string" ? release.indexerId : null,
  };
}

export function notificationEnvelope(event: NotificationEvent, deliveredAt: string): string {
  const explanation = explanationOf(event);
  return JSON.stringify({
    source: "freebootarr",
    version: NOTIFICATION_ENVELOPE_VERSION,
    deliveredAt,
    event: {
      id: event.id,
      at: event.at,
      type: event.type,
      actor: event.actor,
      payload: publicSettingsEventPayload(event.type, event.payload),
    },
    ...(explanation === null ? {} : { explanation }),
  });
}

/**
 * The one sender. It builds the shared HTTP client around the operator's URL,
 * which also makes that origin the one loopback target the origin lock admits —
 * a homelab webhook on 127.0.0.1 is legitimate, and a redirect anywhere else is
 * still refused. Timeout, backoff, byte cap and User-Agent come from `CONFIG`.
 */
export function createWebhookPost(): NotificationPost {
  return async ({ url, body, signal }) => {
    const client = createHttpClient({ baseUrl: url });
    const response = await client.request({
      url,
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      maxBytes: CONFIG.http.maxJsonBytes.default,
      // At-least-once: the envelope carries the event id so a receiver can dedupe.
      retryable: true,
      mutating: true,
      ...(signal === undefined ? {} : { signal }),
    });
    return { status: response.status };
  };
}

function uniqueTypes(events: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const type of events) {
    const trimmed = type.trim();
    if (trimmed.length > 0) seen.add(trimmed);
  }
  return [...seen];
}

/**
 * One poll. It never deletes an event, never moves the cursor backwards and
 * never throws a delivery failure: an unreachable webhook is a recorded fact,
 * not an exception the scheduler has to interpret.
 */
export async function dispatchNotifications(
  deps: NotificationDispatchDeps,
): Promise<NotificationDispatchResult> {
  const log = deps.log ?? NOOP_LOGGER;
  const url = deps.config.webhookUrl.trim();
  const types = uniqueTypes(deps.config.events);

  if (url === "") {
    return {
      configured: false,
      delivered: 0,
      failed: 0,
      skipped: 0,
      cursor: deps.store.read().lastEventId,
      reason: "notifications.webhook_url is blank; nothing is delivered and the cursor does not advance",
    };
  }
  if (types.length === 0) {
    return {
      configured: false,
      delivered: 0,
      failed: 0,
      skipped: 0,
      cursor: deps.store.read().lastEventId,
      reason: "notifications.events is empty; nothing is subscribed and the cursor does not advance",
    };
  }

  // Read through a call, not a field: the abort state can change across the
  // `await` below, and a direct comparison is narrowed by the earlier check so
  // TypeScript would (correctly) call the second one impossible.
  const aborted = (): boolean => deps.signal?.aborted === true;

  const start = deps.store.read();
  const page = deps.store.listAfter(start.lastEventId, types, NOTIFICATION_PAGE_SIZE);
  let delivered = 0;
  let failed = 0;
  let attempted = 0;

  for (const event of page) {
    if (aborted()) break;
    attempted += 1;
    const at = new Date(deps.now()).toISOString();
    try {
      await deps.post({
        url,
        body: notificationEnvelope(event, at),
        ...(deps.signal === undefined ? {} : { signal: deps.signal }),
      });
      deps.store.advance({ lastEventId: event.id, at: deps.now(), delivered: 1, failed: 0 });
      delivered += 1;
    } catch (cause) {
      // A timed-out job is not a failed delivery: the POST may still land.
      if (aborted()) throw cause;

      const reason = scrubNotificationReason(messageOf(cause), url);
      // Record first, then advance: a crash between the two re-delivers an
      // event whose failure is already on the record, never an unrecorded skip.
      deps.record({
        type: NOTIFICATION_DELIVERY_FAILED,
        actor: "core:notifications",
        at,
        subjectKind: "event",
        subjectId: String(event.id),
        payload: { eventId: event.id, eventType: event.type, reason },
      });
      deps.store.advance({
        lastEventId: event.id,
        at: deps.now(),
        delivered: 0,
        failed: 1,
        failure: { eventId: event.id, at: deps.now(), reason },
      });
      failed += 1;
      // Stop the page: the endpoint is down, and the next row would only repeat
      // the same failure. The failed event is already past the cursor.
      break;
    }
  }

  const cursor = deps.store.read().lastEventId;
  log.info("notification dispatch finished", {
    delivered,
    failed,
    skipped: page.length - attempted,
    cursor,
  });
  return {
    configured: true,
    delivered,
    failed,
    skipped: page.length - attempted,
    cursor,
    reason: null,
  };
}
