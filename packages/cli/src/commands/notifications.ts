/**
 * Notifications: what is configured, how far delivery got, and a test send.
 *
 * `status` is the read route the `/events` card also calls. `test` is the
 * control that proves a URL works: it is `mutates: true`, so `--dry-run` prints
 * the request and sends nothing — the operator sees exactly what would be sent,
 * then decides. Neither command can read the webhook URL back in full; the
 * server publishes the host only, because a webhook URL is a secret.
 */

import type { CommandDefinition } from "../command.js";
import type { NotificationsStatusResponse, NotificationTestResponse } from "../api-types.js";
import { keyValues } from "./helpers.js";

const STATUS = "/api/notifications";
const TEST = "/api/notifications/test";

export const notificationsStatusCommand: CommandDefinition = {
  name: "notifications status",
  summary:
    "Read the webhook state, the delivery cursor and the last failure; the URL is never echoed.",
  mutates: false,
  endpoint: `GET ${STATUS}`,
  args: [],
  example: "freebootarr notifications status --json",
  async run({ client }) {
    const payload = await client.get<NotificationsStatusResponse>(STATUS);
    const state = payload.notifications;
    const cursor =
      state.cursor.updatedAt === null
        ? "never delivered"
        : `after event ${state.cursor.lastEventId}, ${state.cursor.ageMs ?? 0} ms ago`;
    return {
      data: payload,
      table: keyValues([
        ["configured", state.configured],
        ["webhook", state.webhook.configured ? (state.webhook.host ?? "configured") : "not configured"],
        ["events", state.events.length === 0 ? "none" : state.events.join(", ")],
        ["cursor", cursor],
        ["pending", state.pending],
        ["delivered", state.cursor.delivered],
        ["failed", state.cursor.failed],
        ["lastFailure", state.lastFailure === null ? "none" : state.lastFailure.reason],
      ]),
      quiet: state.cursor.lastEventId === 0 ? [] : [String(state.cursor.lastEventId)],
    };
  },
};

export const notificationsTestCommand: CommandDefinition = {
  name: "notifications test",
  summary:
    "POST a synthetic envelope to the configured webhook and report its answer; --dry-run sends nothing.",
  mutates: true,
  endpoint: `POST ${TEST}`,
  args: [],
  example: "freebootarr notifications test --json",
  async run({ client }) {
    const payload = await client.request<NotificationTestResponse>("POST", TEST, { body: {} });
    return {
      data: payload,
      table: keyValues([
        ["ok", payload.ok],
        ["at", payload.at],
        ["status", payload.status ?? "no answer"],
        ["reason", payload.reason ?? ""],
      ]),
    };
  },
};
