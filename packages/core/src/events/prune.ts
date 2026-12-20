/**
 * Event prune vocabulary shared by the core service, the route module and the
 * scheduler handler.
 *
 * A leaf module on purpose: `persist/events.ts` needs the scope and marker
 * constants without importing the event-feed surface that imports it.
 */

import { EVENT_TYPE } from "./types.js";

export const EVENT_PRUNE_SCOPE = {
  retention: "retention",
  before: "before",
  all: "all",
} as const;

export const EVENT_PRUNE_SCOPES = [
  EVENT_PRUNE_SCOPE.retention,
  EVENT_PRUNE_SCOPE.before,
  EVENT_PRUNE_SCOPE.all,
] as const;

export type EventPruneScope = (typeof EVENT_PRUNE_SCOPES)[number];

const PRUNE_SCOPE_SET: ReadonlySet<string> = new Set(EVENT_PRUNE_SCOPES);

export function isEventPruneScope(value: unknown): value is EventPruneScope {
  return typeof value === "string" && PRUNE_SCOPE_SET.has(value);
}

/** The typed phrase `POST /api/events/prune` requires to apply `scope: "all"`. */
export const DELETE_ALL_EVENTS_CONFIRMATION = "DELETE ALL EVENTS";

/** The marker row an applied prune leaves so the log explains the deletion. */
export const EVENT_PRUNED_TYPE = EVENT_TYPE.eventPruned;
