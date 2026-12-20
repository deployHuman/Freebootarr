/**
 * Event log retention: how much of the append-only stream is kept and the
 * previewed prune that removes older rows.
 *
 * The stream stays append-only for every ordinary writer: only a prune drops
 * the SQLite delete trigger, deletes in one transaction and restores the
 * trigger before committing. Retention never touches the decisions table.
 *
 * `events.retention_days` (`0` keeps everything) is the scheduled policy; a
 * manual prune can also cut at an explicit instant or clear the log entirely.
 * Every applied prune that deleted rows leaves one `events.pruned` marker.
 */

import { isEventClassId, type EventClassId } from "./event-classes.js";
import {
  DELETE_ALL_EVENTS_CONFIRMATION,
  EVENT_PRUNE_SCOPE,
  EVENT_PRUNE_SCOPES,
  isEventPruneScope,
} from "./event-prune.js";
import type {
  EventPruneRequest,
  EventPruneResponse,
  EventRetentionStats,
} from "./events.js";
import {
  eventRetentionStats as storedEventRetentionStats,
  pruneEvents as storedPruneEvents,
} from "./persist/events.js";
import { effectiveSettings } from "./settings.js";
import { MS_PER_DAY } from "./time.js";

export function eventRetentionStats(now: number = Date.now()): EventRetentionStats {
  return storedEventRetentionStats({
    retentionDays: effectiveSettings().events.retention_days,
    now,
  });
}

export function pruneEvents(request: EventPruneRequest): EventPruneResponse {
  if (!isEventPruneScope(request.scope)) {
    throw new TypeError(
      `scope must be one of ${EVENT_PRUNE_SCOPES.join(", ")} (got ${String(request.scope)})`,
    );
  }
  const nowMs = request.now ?? Date.now();
  const retentionDays = effectiveSettings().events.retention_days;
  const dryRun = request.dryRun !== false;
  const eventClass: EventClassId | null = request.eventClass ?? null;
  if (eventClass !== null && !isEventClassId(eventClass)) {
    throw new TypeError(`eventClass is not a known class (got ${String(eventClass)})`);
  }

  let cutoff: string | null = null;
  if (request.scope === EVENT_PRUNE_SCOPE.retention) {
    if (retentionDays > 0) {
      cutoff = new Date(nowMs - retentionDays * MS_PER_DAY).toISOString();
    }
  } else if (request.scope === EVENT_PRUNE_SCOPE.before) {
    if (typeof request.before !== "string" || request.before.trim().length === 0) {
      throw new TypeError("before is required when scope is before");
    }
    const beforeMs = Date.parse(request.before);
    if (!Number.isFinite(beforeMs)) throw new TypeError("before must be an ISO 8601 date");
    if (beforeMs > nowMs) throw new TypeError("before must not be in the future");
    cutoff = new Date(beforeMs).toISOString();
  }

  if (
    request.scope === EVENT_PRUNE_SCOPE.all &&
    !dryRun &&
    request.confirm !== DELETE_ALL_EVENTS_CONFIRMATION
  ) {
    throw new TypeError(
      `confirm must be ${JSON.stringify(DELETE_ALL_EVENTS_CONFIRMATION)} to delete all events`,
    );
  }

  return storedPruneEvents({
    scope: request.scope,
    cutoff,
    eventClass,
    dryRun,
    actor: request.actor?.trim() || "api",
    at: new Date(nowMs).toISOString(),
    retentionDays,
  });
}
