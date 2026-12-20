/** The event feed and the webhook dispatcher that delivers it. */

export interface EventRecord {
  id: number;
  at: string;
  type: string;
  actor: string;
  mediaType: string | null;
  subjectKind: string | null;
  subjectId: string | null;
  runId: string | null;
  payload: Record<string, unknown>;
}

export interface EventsResponse {
  events: EventRecord[];
}

export type EventPruneScope = "retention" | "before" | "all";

export interface EventClassCount {
  eventClass: string;
  count: number;
}

export interface EventRetentionStats {
  total: number;
  oldestAt: string | null;
  newestAt: string | null;
  retentionDays: number;
  cutoff: string | null;
  expired: number;
  expiredByClass: EventClassCount[];
  byClass: EventClassCount[];
}

export interface EventPruneResponse {
  dryRun: boolean;
  scope: EventPruneScope;
  retentionDays: number;
  cutoff: string | null;
  eventClass: string | null;
  matched: number;
  deleted: number;
  remaining: number;
  oldestAt: string | null;
  newestAt: string | null;
  byClass: EventClassCount[];
  prunedAt: string;
  markerEventId: number | null;
}

/** How far the dispatcher has delivered, as `GET /api/notifications` reports it. */
export interface NotificationCursorView {
  lastEventId: number;
  /** ISO 8601 of the last advance; null when the cursor never moved. */
  updatedAt: string | null;
  /** Milliseconds since that advance; null when it never moved. */
  ageMs: number | null;
  delivered: number;
  failed: number;
}

/** The last undelivered event, with the URL already scrubbed from the reason. */
export interface NotificationFailureView {
  eventId: number;
  at: string;
  reason: string;
}

export interface NotificationsStatusResponse {
  notifications: {
    configured: boolean;
    /** The host only: the path and query may carry a token. */
    webhook: { configured: boolean; host: string | null };
    events: string[];
    cursor: NotificationCursorView;
    lastFailure: NotificationFailureView | null;
    /** Events after the cursor that match the subscription. */
    pending: number;
  };
}

/**
 * The outcome of `POST /api/notifications/test`. A webhook that refuses is
 * `ok: false` from us with status 200: the test itself succeeded.
 */
export interface NotificationTestResponse {
  ok: boolean;
  at: string;
  /** The webhook's answer, when it answered at all. */
  status?: number;
  reason?: string;
}
