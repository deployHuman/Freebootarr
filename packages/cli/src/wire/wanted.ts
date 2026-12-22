/** Wanted subjects, their domains and what a discovery run published. */

import type { PageInfo } from "./common.js";

/** Wanted / discovery. Mirrors `packages/server/src/wanted.ts`. */
export interface WantedStatusReasonView {
  gate: string;
  message: string;
  count: number;
}

export interface WantedAcquireStatusView {
  phase: string;
  summary: string;
  detail: string | null;
  lastSearchedAt: string | null;
  considered: number;
  approved: number;
  rejected: number;
  deferred: number;
  reasons: WantedStatusReasonView[];
  decisionId: number | null;
  grabId: string | null;
  grabState: string | null;
  nextRetryAt: string | null;
}

export interface WantedItemView {
  id: string;
  domainId: string;
  mediaType: string;
  subjectKind: string;
  subjectId: string;
  subjectName: string;
  state: string;
  reason: string | null;
  reasonCode?: string | null;
  createdAt: string;
  updatedAt: string;
  runId: string | null;
  /** Absent means the media type's quality gate applies. */
  quality?: "best";
  /** Provider original title when subjectName is localized; fallback indexer query. */
  originalTitle?: string | null;
  /** Latest search/grab evidence behind the item; present on the list route. */
  status?: WantedAcquireStatusView | null;
}

export interface WantedCandidateGrabResponse {
  dryRun: boolean;
  decisionId: number | null;
  overrideUsed: boolean;
  preview: {
    title: string;
    qualityLabel: string;
    approved: boolean;
    overrideRequired: boolean;
    gate: string | null;
    reason: string | null;
    reasonCode: string | null;
    reasonSource: string | null;
    grabbed: { grabId: string; state: string; clientId: string | null; clientItemId?: string | null } | null;
    inClient: boolean;
  };
  grab: {
    id: string;
    state: string;
    clientId: string | null;
    clientItemId: string | null;
    endReason: string | null;
    endReasonLabel?: string | null;
    endReasonHint?: string | null;
    decisionId: number;
  } | null;
}

export interface WantedDomainView {
  id: string;
  mediaType: string;
  subjectKind: string;
  label: string;
  description: string;
  unit: string;
  sources: { id: string; label: string }[];
  sourceCount: number;
  hasSources: boolean;
  ownership: string;
  note: string | null;
  counts: { total: number; byState: Record<string, number> };
  limits?: {
    mediaType: string;
    daily: { limit: number; used: number; remaining: number | null };
    total: { limit: number; used: number; remaining: number | null };
    blockedBy: "daily" | "total" | null;
  };
}

export interface WantedDomainsResponse {
  domains: WantedDomainView[];
  states: string[];
  transitions: Record<string, readonly string[]>;
  actor: string;
}

export interface WantedListResponse {
  items: WantedItemView[];
  page?: PageInfo;
}

export interface WantedItemResponse {
  item: WantedItemView;
  created?: boolean;
}

export interface WantedRemoval {
  removed: boolean;
  id: string;
}

export interface WantedSourceReportView {
  id: string;
  label: string;
  runId: string;
  considered: number;
  published: number;
  belowFloor: number;
  rejected: number;
  deferred: number;
  promoted: number;
  byGate: Record<string, number>;
  byReason: Record<string, number>;
  durationMs: number;
  error: string | null;
}

export interface DiscoveryRunReportView {
  runId: string;
  domainId: string;
  mediaType: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  floor: number;
  considered: number;
  published: number;
  belowFloor: number;
  rejected: number;
  deferred: number;
  promoted: number;
  held?: number;
  weights: Record<string, number>;
  byGate: Record<string, number>;
  byReason: Record<string, number>;
  sources: WantedSourceReportView[];
  errors: { source: string; message: string }[];
  note: string | null;
}

export interface WantedRunResponse {
  report: DiscoveryRunReportView;
}

export interface WantedBulkRefusalView {
  id: string;
  code: string;
  message: string;
}

export interface WantedBulkReportView {
  dryRun: boolean;
  action: string;
  state: string | null;
  matched: number;
  changed: number;
  unchanged: number;
  refused: number;
  changedIds: string[];
  refusals: WantedBulkRefusalView[];
}

export interface WantedBulkResponse {
  report: WantedBulkReportView;
}
