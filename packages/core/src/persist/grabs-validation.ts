/**
 * Input validation for grab records and send intents.
 *
 * Pure checks with no database access: a rejected record never reaches SQL.
 */

import {
  SEND_INTENT_STATE,
  isDownloadState,
  isSendIntentState,
  type GrabRecord,
  type SendIntent,
} from "../downloads/types.js";
import { requireStringValue } from "../validators.js";
import { nonEmptyText, timestampField } from "./fields.js";

function optionalText(value: unknown, field: string): string | null {
  if (value === null) return null;
  return nonEmptyText(value, field);
}

/**
 * A decision link is a positive row id or nothing. Zero, a fraction, a string
 * and `undefined` are all refused: `undefined` would quietly become "no
 * decision", and the record type has no such value.
 */
function decisionLink(value: unknown): number | null {
  if (value === null) return null;
  if (!Number.isSafeInteger(value) || (value as number) <= 0) {
    throw new TypeError("grab.decisionId must be a positive integer or null");
  }
  return value as number;
}

export function assertGrab(grab: GrabRecord): GrabRecord {
  nonEmptyText(grab.id, "grab.id");
  nonEmptyText(grab.releaseId, "grab.releaseId");
  if (grab.title !== undefined && grab.title !== null && grab.title.trim().length === 0) {
    throw new TypeError("grab.title must be a non-empty string when present");
  }
  requireStringValue(grab.intentId, "grab.intentId");
  requireStringValue(grab.clientId, "grab.clientId");
  optionalText(grab.clientItemId, "grab.clientItemId");
  if (!isDownloadState(grab.state)) {
    throw new TypeError(`grab.state must be a download state (got ${String(grab.state)})`);
  }
  timestampField(grab.attempts, "grab.attempts");
  timestampField(grab.lastSeenAt, "grab.lastSeenAt");
  timestampField(grab.createdAt, "grab.createdAt");
  optionalText(grab.endReason, "grab.endReason");
  decisionLink(grab.decisionId);
  return grab;
}

export function assertIntent(intent: SendIntent): SendIntent {
  nonEmptyText(intent.id, "intent.id");
  if (intent.grabId !== undefined) nonEmptyText(intent.grabId, "intent.grabId");
  nonEmptyText(intent.clientId, "intent.clientId");
  nonEmptyText(intent.releaseId, "intent.releaseId");
  nonEmptyText(intent.link, "intent.link");
  if (intent.category !== null && typeof intent.category !== "string") {
    throw new TypeError("intent.category must be a string or null");
  }
  nonEmptyText(intent.marker, "intent.marker");
  optionalText(intent.expectedId, "intent.expectedId");
  if (!isSendIntentState(intent.state)) {
    throw new TypeError(`intent.state must be a send-intent state (got ${String(intent.state)})`);
  }
  timestampField(intent.createdAt, "intent.createdAt");
  if (intent.resolvedAt !== null) timestampField(intent.resolvedAt, "intent.resolvedAt");
  if ((intent.state === SEND_INTENT_STATE.pending) !== (intent.resolvedAt === null)) {
    throw new TypeError("a pending intent has no resolvedAt and a settled one has a time");
  }
  return intent;
}
