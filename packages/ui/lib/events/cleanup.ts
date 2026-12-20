import type { EventPruneScope } from "../types";
import { EVENT_PRUNE_SCOPE } from "./constants";

export interface PruneSelection {
  readonly scope: EventPruneScope;
  readonly eventClass: string;
  /** The date input value (`YYYY-MM-DD`); only used when scope is `before`. */
  readonly beforeDate: string;
}

export const DEFAULT_PRUNE_SELECTION: PruneSelection = {
  scope: EVENT_PRUNE_SCOPE.retention,
  eventClass: "",
  beforeDate: "",
};

/** Identifies one selection so an apply cannot reuse a preview for another. */
export function pruneSelectionKey(selection: PruneSelection): string {
  return JSON.stringify({
    scope: selection.scope,
    eventClass: selection.eventClass,
    beforeDate: selection.scope === EVENT_PRUNE_SCOPE.before ? selection.beforeDate : null,
  });
}

export function pruneRequest(selection: PruneSelection): Record<string, unknown> {
  const request: Record<string, unknown> = { scope: selection.scope };
  if (selection.eventClass.length > 0) request.eventClass = selection.eventClass;
  if (selection.scope === EVENT_PRUNE_SCOPE.before) {
    request.before = `${selection.beforeDate}T00:00:00.000Z`;
  }
  return request;
}
