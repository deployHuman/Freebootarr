/** Grabs: the queue, the history, and sending a release to a download client. */

import type { MediaType, ProviderUnavailable } from "./common.js";

/** Download read routes. Mirrors `packages/server/src/downloads.ts`. */
export interface GrabView {
  id: string;
  releaseId: string;
  /** Release title when recorded or supplied by the caller; null on older rows. */
  title?: string | null;
  state: string;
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

export interface GrabChainEntry {
  intentId: string;
  clientId: string;
  state: "pending" | "resolved" | "abandoned";
  expectedId: string | null;
  createdAt: string;
  resolvedAt: string | null;
  waitedMs: number | null;
  current: boolean;
}

/** A history row: the grab, how it ended, and the clients it passed through. */
export type GrabHistoryEntry = GrabView & { outcome: string; chain: GrabChainEntry[] };

export interface DownloadsQueueResponse {
  grabs: GrabView[];
  counts: Record<string, unknown>;
  generatedAt: string;
}

export interface DownloadsHistoryResponse {
  grabs: GrabHistoryEntry[];
  counts: Record<string, unknown>;
  returned: number;
  generatedAt: string;
  note: string;
}

export interface DownloadsDetailResponse {
  grab: GrabView;
  chain: GrabChainEntry[];
  attemptsRecorded: number;
  generatedAt: string;
}

/** One configured download client, as the acquisition routes report it. */
export interface AcquisitionClientView {
  id: string;
  implementation: string;
  name: string;
  available: boolean;
}

export interface AcquisitionClientsResponse {
  clients: AcquisitionClientView[];
  unavailable: ProviderUnavailable[];
}

/** The send record; it never carries the link that was sent. */
export interface AcquisitionGrabView {
  id: string;
  releaseId: string;
  title?: string | null;
  state: string;
  clientId: string | null;
  clientItemId: string | null;
  attempts: number;
  endReason: string | null;
  endReasonLabel?: string | null;
  endReasonHint?: string | null;
}

export interface AcquisitionGrabResponse {
  grab: AcquisitionGrabView;
}

/** The media-folder layout, plan and apply result (`server/download-folders.ts`). */
export type DownloadFolderMode = "categories" | "paths" | "manual";

export type DownloadFolderState =
  | "present"
  | "missing"
  | "no-folder"
  | "different-folder"
  | "routed"
  | "no-base"
  | "manual";

export type DownloadFolderClientAction =
  | "none"
  | "would-create"
  | "created"
  | "exists"
  | "would-repair"
  | "repaired"
  | "failed";

export type DownloadFolderLocalAction = "none" | "would-create" | "created" | "exists" | "failed";

export interface DownloadFolderPlanItem {
  mediaType: string;
  label: string;
  category: string;
  path: string | null;
  existingName: string | null;
  existingPath: string | null;
  state: DownloadFolderState;
  repairable: boolean;
  localPath: string | null;
  localExists: boolean | null;
}

export interface DownloadFolderPlanResponse {
  providerId: string;
  name: string;
  implementation: string;
  mode: DownloadFolderMode;
  basePath: string | null;
  baseSource: "configured" | "client" | "none";
  note: string;
  folders: DownloadFolderPlanItem[];
}

export interface DownloadFolderApplyItem extends DownloadFolderPlanItem {
  clientAction: DownloadFolderClientAction;
  clientDetail: string | null;
  localAction: DownloadFolderLocalAction;
  localDetail: string | null;
}

export interface DownloadFolderApplyResponse {
  providerId: string;
  name: string;
  implementation: string;
  mode: DownloadFolderMode;
  basePath: string | null;
  baseSource: "configured" | "client" | "none";
  note: string;
  dryRun: boolean;
  repair: boolean;
  folders: DownloadFolderApplyItem[];
  created: number;
  repaired: number;
  localCreated: number;
  failed: number;
  changed: boolean;
}
