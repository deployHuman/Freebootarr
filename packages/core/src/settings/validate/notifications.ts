import { MAX_NOTIFICATION_EVENT_TYPES, NOTIFICATION_KEYS } from "../specs.js";
import { validateShape } from "./shape.js";
import type { ValidationError } from "./types.js";

/**
 * One absolute http(s) URL, or the exact empty string. "Blank is off" is the
 * published `allowEmpty`, and anything that is neither blank nor a URL would
 * only fail later inside the HTTP client — where the operator would see a job
 * failure instead of a refused save.
 */
function validateWebhookUrl(value: unknown, errors: ValidationError[]): void {
  if (typeof value !== "string") {
    errors.push({ path: "notifications.webhook_url", message: "must be a string" });
    return;
  }
  if (value.trim().length === 0) return;
  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    errors.push({
      path: "notifications.webhook_url",
      message: "must be an absolute http or https URL, or blank to switch delivery off",
    });
    return;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    errors.push({
      path: "notifications.webhook_url",
      message: "must be an absolute http or https URL, or blank to switch delivery off",
    });
  }
}

/**
 * Event types are the stream's open vocabulary, so this checks shape and
 * uniqueness, not membership: a subscription to a type nothing emits yet is
 * legitimate, and closing the list here would be a second, drifting home for
 * what `appendEvent` accepts.
 */
function validateNotificationEvents(value: unknown, errors: ValidationError[]): void {
  const path = "notifications.events";
  if (!Array.isArray(value)) {
    errors.push({ path, message: "must be an array of event types" });
    return;
  }
  if (value.length > MAX_NOTIFICATION_EVENT_TYPES) {
    errors.push({ path, message: `must hold at most ${MAX_NOTIFICATION_EVENT_TYPES} event types` });
  }
  const seen = new Set<string>();
  for (const [index, entry] of value.entries()) {
    if (
      typeof entry !== "string" ||
      entry.trim().length === 0 ||
      entry !== entry.trim() ||
      !/^[a-z0-9][a-z0-9._-]{0,127}$/.test(entry)
    ) {
      errors.push({
        path,
        message: `entry ${index} must be a lowercase event type such as job.failed`,
      });
      continue;
    }
    if (seen.has(entry)) {
      errors.push({ path, message: `duplicate event type ${entry}` });
      continue;
    }
    seen.add(entry);
  }
}

export function validateNotifications(value: unknown, errors: ValidationError[]): void {
  if (!validateShape("notifications", value, NOTIFICATION_KEYS, errors)) return;
  const settings = value as Record<string, unknown>;
  if ("webhook_url" in settings) validateWebhookUrl(settings.webhook_url, errors);
  if ("events" in settings) validateNotificationEvents(settings.events, errors);
}
