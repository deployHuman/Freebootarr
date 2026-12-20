/**
 * Notification routes: what is configured, how far delivery got, and a test
 * button that proves the URL without consuming a real event.
 *
 * A router module like `indexers.ts`: `handleNotifications` returns true when
 * it handled the request and false otherwise, so `app.ts` mounts it with one
 * line. The dispatcher itself is core; this file is the HTTP shape and nothing
 * else.
 *
 * ## The URL is never echoed
 *
 * A webhook URL routinely carries a token in its query string, so the read
 * shape publishes `configured` and the host only — never the path, the query or
 * the complete string. A failure reason is scrubbed by the same
 * `scrubNotificationReason` the recorder uses, so an error that named the path
 * cannot leak it through the status route either.
 *
 * ## The test route sends, and only the operator decides
 *
 * `POST /api/notifications/test` builds the same envelope the dispatcher builds
 * and posts it with the same sender. It touches no cursor and records no event:
 * a test that advanced the cursor would swallow real notifications, and a test
 * that appended `notifications.delivery_failed` would make the stream look like
 * something broke when the operator only pressed a button. A webhook that
 * answers 500 is a reported failure with status 200 from us, because the test
 * succeeded — it learned the answer. The CLI marks the command `mutates`, so
 * `--dry-run` prints the request and sends nothing.
 *
 * ## The default wiring
 *
 * Created on first use, never at import: importing this module must not open a
 * database. Settings are read per request so a saved URL takes effect without a
 * restart.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  OUTBOUND_EVENT_TYPE,
  messageOf,
  SqlNotificationStore,
  createWebhookPost,
  effectiveSettings,
  notificationConfigFromSettings,
  notificationEnvelope,
  scrubNotificationReason,
  type NotificationConfig,
  type NotificationCursorState,
  type NotificationPost,
} from "@freebootarr/core";
import { HttpError, requireMethod, send } from "./http.js";

/** The slice of the store the routes read; the dispatcher needs more. */
export interface NotificationStatusStore {
  read(): NotificationCursorState;
  countAfter(afterId: number, types: readonly string[]): number;
}

export interface NotificationDeps {
  readonly config: () => NotificationConfig;
  readonly store: NotificationStatusStore;
  readonly post: NotificationPost;
  readonly now: () => number;
}

export interface NotificationCursorView {
  readonly lastEventId: number;
  readonly updatedAt: string | null;
  readonly ageMs: number | null;
  readonly delivered: number;
  readonly failed: number;
}

export interface NotificationStatusView {
  readonly configured: boolean;
  readonly webhook: { readonly configured: boolean; readonly host: string | null };
  readonly events: readonly string[];
  readonly cursor: NotificationCursorView;
  readonly lastFailure: {
    readonly eventId: number;
    readonly at: string;
    readonly reason: string;
  } | null;
  /** Events after the cursor matching the subscription; the backlog, in rows. */
  readonly pending: number;
}

export interface NotificationTestView {
  readonly ok: boolean;
  readonly at: string;
  /** The webhook's answer when it answered; absent when it did not. */
  readonly status?: number;
  readonly reason?: string;
}

/** The host and port only: never the path or the query, which can be a secret. */
function webhookHost(webhookUrl: string): string | null {
  try {
    return new URL(webhookUrl).host;
  } catch {
    return null;
  }
}

function statusView(deps: NotificationDeps): NotificationStatusView {
  const config = deps.config();
  const state = deps.store.read();
  const webhookUrl = config.webhookUrl.trim();
  const now = deps.now();
  return {
    configured: webhookUrl.length > 0,
    webhook: { configured: webhookUrl.length > 0, host: webhookHost(webhookUrl) },
    events: [...config.events],
    cursor: {
      lastEventId: state.lastEventId,
      updatedAt: state.updatedAt === null ? null : new Date(state.updatedAt).toISOString(),
      ageMs: state.updatedAt === null ? null : Math.max(0, now - state.updatedAt),
      delivered: state.delivered,
      failed: state.failed,
    },
    lastFailure:
      state.lastFailure === null
        ? null
        : {
            eventId: state.lastFailure.eventId,
            at: new Date(state.lastFailure.at).toISOString(),
            reason: scrubNotificationReason(state.lastFailure.reason, webhookUrl),
          },
    pending: deps.store.countAfter(state.lastEventId, config.events),
  };
}

let shared: NotificationDeps | null = null;

export function defaultNotificationDeps(): NotificationDeps {
  if (shared === null) {
    shared = {
      config: () => notificationConfigFromSettings(effectiveSettings()),
      store: new SqlNotificationStore(),
      post: createWebhookPost(),
      now: Date.now,
    };
  }
  return shared;
}

export async function handleNotifications(
  request: IncomingMessage,
  response: ServerResponse,
  _url: URL,
  path: string,
  _method: string,
  deps: NotificationDeps = defaultNotificationDeps(),
): Promise<boolean> {
  if (path !== "/api/notifications" && path !== "/api/notifications/test") return false;

  if (path === "/api/notifications") {
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, { notifications: statusView(deps) });
    return true;
  }

  if (!requireMethod(request, response, ["POST"])) return true;

  const webhookUrl = deps.config().webhookUrl.trim();
  if (webhookUrl.length === 0) {
    throw new HttpError(
      400,
      "notifications.webhook_url is blank; configure a webhook before sending a test",
    );
  }

  // A synthetic event with id 0: it is visibly not a row from the stream, so a
  // receiver never mistakes a test for a delivery it can dedupe against.
  const at = new Date(deps.now()).toISOString();
  const envelope = notificationEnvelope(
    {
      id: 0,
      at,
      type: OUTBOUND_EVENT_TYPE.notificationsTest,
      actor: "api:notifications",
      payload: { test: true, note: "Synthetic payload from POST /api/notifications/test" },
    },
    at,
  );

  try {
    const delivery = await deps.post({ url: webhookUrl, body: envelope });
    const body: NotificationTestView = { ok: true, at, status: delivery.status };
    send(response, 200, body);
  } catch (cause) {
    // The webhook's failure is the answer, not our failure: 200 with ok:false.
    const body: NotificationTestView = {
      ok: false,
      at,
      reason: scrubNotificationReason(messageOf(cause), webhookUrl),
    };
    send(response, 200, body);
  }
  return true;
}
