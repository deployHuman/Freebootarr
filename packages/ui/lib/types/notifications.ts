/** How far the notification dispatcher has delivered. */
export interface NotificationCursorView {
  lastEventId: number;
  updatedAt: string | null;
  ageMs: number | null;
  delivered: number;
  failed: number;
}

export interface NotificationFailureView {
  eventId: number;
  at: string;
  reason: string;
}

export interface NotificationsStatus {
  configured: boolean;
  /** The host only: the path and query may carry a token. */
  webhook: { configured: boolean; host: string | null };
  events: string[];
  cursor: NotificationCursorView;
  lastFailure: NotificationFailureView | null;
  pending: number;
}

export interface NotificationsStatusResponse {
  notifications: NotificationsStatus;
}

/** A refused webhook is `ok: false` with HTTP 200: the test itself succeeded. */
export interface NotificationTestResponse {
  ok: boolean;
  at: string;
  status?: number;
  reason?: string;
}
