/** Subtitle and notification leaf specs. */

import type { SettingSpecEntry } from "./spec-types.js";

export const NOTIFICATION_SPECS: Readonly<Record<string, SettingSpecEntry>> = {
  "subtitles.providers": {
    kind: "list",
    group: "subtitles",
    itemKind: "string",
    help:
      "Subtitle providers to try, in order. Only configured providers answer; an empty list uses the built-in order.",
  },
  "subtitles.languages": {
    kind: "list",
    group: "subtitles",
    itemKind: "language",
    help:
      "Ordered subtitle language tags such as en or sv-SE. Empty follows Discover → Language without its region.",
  },
  "notifications.webhook_url": {
    kind: "text",
    group: "notifications",
    allowEmpty: true,
    writeOnly: true,
    help:
      "The address that receives events. Enter a new URL to replace it, or clear it to switch delivery off.",
  },
  "notifications.events": {
    kind: "list",
    group: "notifications",
    itemKind: "string",
    help:
      "Event types delivered to the webhook, in the stream's own vocabulary. " +
      "An empty list subscribes to nothing; turning delivery back on replays the backlog.",
  },
};
