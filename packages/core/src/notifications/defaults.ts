/**
 * The default composition: settings → config → dispatch → the run summary.
 *
 * This is the one place the dispatcher meets the process services (the settings
 * store, the SQL cursor and the shared event stream). `dispatch.ts` takes all
 * three as seams so its tests never open a database; this module builds the real
 * ones for the `notifications-poll` job.
 *
 * The handler re-reads settings on every tick, not once at composition: a
 * webhook URL saved through `PATCH /api/settings` takes effect on the next poll
 * without a restart. The summary is exactly the four counts the job history
 * promises (`delivered`, `failed`, `skipped`, `cursor`) plus the off-state
 * reason when there is one.
 */

import { appendEvent } from "../events/stream.js";
import type { JobContext, JobHandler } from "../jobs/types.js";
import { SqlNotificationStore } from "../persist/notifications.js";
import { effectiveSettings, type Settings } from "../settings.js";
import {
  createWebhookPost,
  dispatchNotifications,
  type NotificationConfig,
} from "./dispatch.js";

/** The settings keys the dispatcher reads, in one projection. */
export function notificationConfigFromSettings(settings: Settings): NotificationConfig {
  return Object.freeze({
    webhookUrl: settings.notifications.webhook_url,
    events: [...settings.notifications.events],
  });
}

/**
 * The shipped `notifications-poll` handler. It never throws a delivery failure:
 * the dispatcher records one and reports it, so a dead webhook shows up as a
 * summary with `failed: 1` and a `notifications.delivery_failed` event, while a
 * timeout or an abort from the scheduler still fails the attempt and leaves the
 * cursor untouched.
 */
export function createNotificationsPollHandler(): JobHandler {
  return async (context: JobContext) => {
    const result = await dispatchNotifications({
      store: new SqlNotificationStore(),
      post: createWebhookPost(),
      config: notificationConfigFromSettings(effectiveSettings()),
      now: () => context.now,
      record: (event) => {
        appendEvent(event);
      },
      signal: context.signal,
      log: context.log,
    });
    return {
      configured: result.configured,
      delivered: result.delivered,
      failed: result.failed,
      skipped: result.skipped,
      cursor: result.cursor,
      ...(result.reason === null ? {} : { reason: result.reason }),
    };
  };
}
