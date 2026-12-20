/**
 * The append-only event stream. Plugins and the UI read the same feed, so a
 * settings change and a recorded decision are visible through one ordered log
 * instead of two private audit trails.
 *
 * Append-only is enforced by SQLite triggers, not convention: an UPDATE or
 * DELETE on `events` aborts. Retention pruning (`event-cleanup.ts`) is the one
 * controlled exception: it drops the delete trigger inside a transaction,
 * deletes older rows, appends one `events.pruned` marker and restores the
 * trigger before committing. Decisions are never pruned.
 *
 * This module is the public surface. The SQL lives in `persist/events.ts`;
 * settings audit data is projected here before writing or exposing a row.
 */

import type { Gate, MediaType, Outcome } from "./domain.js";
import type { EventClassId } from "./event-classes.js";
import type { EventPruneScope } from "./event-prune.js";
import { appendEvent as appendStoredEvent, listEvents as listStoredEvents } from "./persist/events.js";
import { publicSettingsEventPayload } from "./settings/public.js";

export {
  DELETE_ALL_EVENTS_CONFIRMATION,
  EVENT_PRUNED_TYPE,
  EVENT_PRUNE_SCOPE,
  EVENT_PRUNE_SCOPES,
  isEventPruneScope,
} from "./event-prune.js";
export type { EventPruneScope } from "./event-prune.js";

export interface NewEvent {
  type: string;
  actor: string;
  at?: string;
  mediaType?: MediaType | null;
  subjectKind?: string | null;
  subjectId?: string | null;
  runId?: string | null;
  payload?: Record<string, unknown>;
}

export interface EventRecord {
  id: number;
  at: string;
  type: string;
  actor: string;
  mediaType: MediaType | null;
  subjectKind: string | null;
  subjectId: string | null;
  runId: string | null;
  payload: Record<string, unknown>;
}

export interface EventFilter {
  afterId?: number | undefined;
  type?: string | undefined;
  eventClass?: EventClassId | undefined;
  mediaType?: MediaType | undefined;
  subjectId?: string | undefined;
  runId?: string | undefined;
  outcome?: Outcome | undefined;
  gate?: Gate | undefined;
  reasonCode?: Gate | undefined;
  releaseIdentity?: string | undefined;
  limit?: number | undefined;
}

export interface EventClassCount {
  readonly eventClass: EventClassId;
  readonly count: number;
}

export interface EventRetentionStats {
  readonly total: number;
  readonly oldestAt: string | null;
  readonly newestAt: string | null;
  readonly retentionDays: number;
  /** Rows older than this instant are expired; null when retention is disabled. */
  readonly cutoff: string | null;
  readonly expired: number;
  readonly expiredByClass: readonly EventClassCount[];
  readonly byClass: readonly EventClassCount[];
}

export interface EventPruneRequest {
  readonly scope: EventPruneScope;
  /** Defaults to true: a preview never deletes anything. */
  readonly dryRun?: boolean;
  /** Required for `scope: "before"`: delete rows with `at` strictly before it. */
  readonly before?: string;
  readonly eventClass?: EventClassId;
  readonly actor?: string;
  readonly now?: number;
  /** Must equal `DELETE_ALL_EVENTS_CONFIRMATION` to apply `scope: "all"`. */
  readonly confirm?: string;
}

export interface EventPruneResponse {
  readonly dryRun: boolean;
  readonly scope: EventPruneScope;
  readonly retentionDays: number;
  readonly cutoff: string | null;
  readonly eventClass: EventClassId | null;
  /** Rows matching the scope: what a preview would delete or an apply deleted. */
  readonly matched: number;
  readonly deleted: number;
  /** Rows left after the operation, excluding the `events.pruned` marker. */
  readonly remaining: number;
  readonly oldestAt: string | null;
  readonly newestAt: string | null;
  readonly byClass: readonly EventClassCount[];
  readonly prunedAt: string;
  /** The `events.pruned` record appended on an apply; null on a preview or no-op. */
  readonly markerEventId: number | null;
}

export function appendEvent(event: NewEvent): EventRecord {
  if (event.payload == null) return appendStoredEvent(event);
  const payload = publicSettingsEventPayload(event.type, event.payload);
  return appendStoredEvent(payload === event.payload ? event : { ...event, payload });
}

export function listEvents(filter: EventFilter = {}): EventRecord[] {
  return listStoredEvents(filter).map((event) => {
    const payload = publicSettingsEventPayload(event.type, event.payload);
    return payload === event.payload ? event : { ...event, payload };
  });
}
