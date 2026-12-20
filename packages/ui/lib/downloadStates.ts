/**
 * Dashboard-side constants for the download state vocabulary.
 *
 * The wire keeps the same literal names the server writes; naming them once
 * here means the Downloads page filters, tones and labels never compare or
 * repeat a bare string.
 */

import type { DownloadState, SendIntentState } from "./types";

export const DOWNLOAD_STATE = {
  sent: "sent",
  queued: "queued",
  downloading: "downloading",
  stalled: "stalled",
  paused: "paused",
  finished: "finished",
  failed: "failed",
  vanished: "vanished",
  cleaned: "cleaned",
} as const satisfies Record<DownloadState, DownloadState>;

export const DOWNLOAD_STATE_GROUP_KEY = {
  active: "active",
  done: "done",
  problem: "problem",
} as const;

export type DownloadStateGroup = (typeof DOWNLOAD_STATE_GROUP_KEY)[keyof typeof DOWNLOAD_STATE_GROUP_KEY];

/** The filter labels in the order the Downloads page offers them. */
export const DOWNLOAD_STATE_GROUP_LABELS: Readonly<Record<DownloadStateGroup, string>> = {
  [DOWNLOAD_STATE_GROUP_KEY.active]: "Active",
  [DOWNLOAD_STATE_GROUP_KEY.done]: "Finished / imported",
  [DOWNLOAD_STATE_GROUP_KEY.problem]: "Failed / vanished",
};

export const DOWNLOAD_STATE_GROUP: Readonly<Record<DownloadState, DownloadStateGroup>> = {
  [DOWNLOAD_STATE.sent]: DOWNLOAD_STATE_GROUP_KEY.active,
  [DOWNLOAD_STATE.queued]: DOWNLOAD_STATE_GROUP_KEY.active,
  [DOWNLOAD_STATE.downloading]: DOWNLOAD_STATE_GROUP_KEY.active,
  [DOWNLOAD_STATE.stalled]: DOWNLOAD_STATE_GROUP_KEY.active,
  [DOWNLOAD_STATE.paused]: DOWNLOAD_STATE_GROUP_KEY.active,
  [DOWNLOAD_STATE.finished]: DOWNLOAD_STATE_GROUP_KEY.done,
  [DOWNLOAD_STATE.cleaned]: DOWNLOAD_STATE_GROUP_KEY.done,
  [DOWNLOAD_STATE.failed]: DOWNLOAD_STATE_GROUP_KEY.problem,
  [DOWNLOAD_STATE.vanished]: DOWNLOAD_STATE_GROUP_KEY.problem,
};

export const DOWNLOAD_STATE_TONE: Readonly<Record<DownloadState, string>> = {
  [DOWNLOAD_STATE.downloading]: "ready",
  [DOWNLOAD_STATE.finished]: "ready",
  [DOWNLOAD_STATE.stalled]: "deferred",
  [DOWNLOAD_STATE.failed]: "rejected",
  [DOWNLOAD_STATE.vanished]: "rejected",
  [DOWNLOAD_STATE.paused]: "neutral",
  [DOWNLOAD_STATE.cleaned]: "neutral",
  [DOWNLOAD_STATE.sent]: "planned",
  [DOWNLOAD_STATE.queued]: "planned",
};

export const SEND_INTENT_STATE = {
  pending: "pending",
  resolved: "resolved",
  abandoned: "abandoned",
} as const satisfies Record<SendIntentState, SendIntentState>;

export const SEND_INTENT_STATE_TONE: Readonly<Record<SendIntentState, string>> = {
  [SEND_INTENT_STATE.resolved]: "ready",
  [SEND_INTENT_STATE.pending]: "deferred",
  [SEND_INTENT_STATE.abandoned]: "planned",
};
