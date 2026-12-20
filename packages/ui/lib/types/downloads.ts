import type { MediaType } from "./decisions-events";

export type DownloadState =
  | "sent"
  | "queued"
  | "downloading"
  | "stalled"
  | "paused"
  | "finished"
  | "failed"
  | "vanished"
  | "cleaned";

export type SendIntentState = "pending" | "resolved" | "abandoned";

/** A grab as `/api/downloads/queue` returns it. */
export interface GrabView {
  id: string;
  releaseId: string;
  /** Release title when recorded or supplied by the caller; null on older rows. */
  title?: string | null;
  state: DownloadState;
  attempts: number;
  clientId: string | null;
  clientItemId: string | null;
  createdAt: string;
  lastSeenAt: string;
  ageMs: number;
  unseenForMs: number;
  endReason: string | null;
  /** Human sentence for endReason, from the server's shared description. */
  endReasonLabel?: string | null;
  /** What to check next for endReason, when there is a clear step. */
  endReasonHint?: string | null;
  decisionId: number | null;
  /** The library catalog key behind the approving decision, when one exists. */
  catalogKey?: string | null;
  /** Media type of that library subject, for the link's scope. */
  mediaType?: MediaType | null;
}

/** One send attempt, oldest first; `current` marks the grab's last intent. */
export interface DownloadAttempt {
  intentId: string;
  clientId: string;
  state: SendIntentState;
  expectedId: string | null;
  createdAt: string;
  resolvedAt: string | null;
  waitedMs: number | null;
  current: boolean;
}

export interface HistoryGrabView extends GrabView {
  outcome: string;
  chain: DownloadAttempt[];
}

export interface DownloadsCounts {
  total: number;
  byState: Record<string, number>;
}

export interface DownloadsQueueResponse {
  grabs: GrabView[];
  counts: DownloadsCounts;
  generatedAt: string;
}

export interface DownloadsHistoryResponse {
  grabs: HistoryGrabView[];
  counts: DownloadsCounts;
  returned: number;
  generatedAt: string;
  note: string;
}

export interface DownloadDetailResponse {
  grab: GrabView;
  chain: DownloadAttempt[];
  attemptsRecorded: number;
  generatedAt: string;
}
