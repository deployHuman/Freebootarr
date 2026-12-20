/**
 * The public shapes of the wanted -> search -> grab pass.
 *
 * They live here so the evaluation module and the orchestrator can both speak
 * them without either importing the other; `acquire.ts` re-exports every public
 * name unchanged.
 */

import type { SearchRequest } from "../indexers/index.js";
import type { SearchCandidate } from "../search/index.js";
import type { Gate } from "../domain.js";
import type { Decision, DecisionQuality } from "../decisions.js";
import type { Settings } from "../settings/specs.js";
import type { Logger } from "../logs/logger.js";
import type { WantedItem } from "./types.js";
import type { WantedStore } from "./store.js";
import type { WantedAcquireCandidateQuality } from "./acquire-match.js";

export const ACQUIRE_OUTCOME = Object.freeze({
  grabbed: "grabbed",
  preview: "preview",
  noMatch: "no_match",
  refused: "refused",
  error: "error",
  skipped: "skipped",
} as const);

export interface WantedAcquireSearchResult {
  readonly candidates: readonly SearchCandidate[];
  readonly outcomes?: readonly {
    readonly indexerId: string;
    readonly status: string;
    readonly error: string | null;
  }[];
  readonly unavailable?: readonly { readonly providerId: string; readonly reason: string }[];
  readonly deadlineExceeded?: boolean;
}

export interface WantedAcquireGrabInput {
  readonly wanted: WantedItem;
  readonly candidate: SearchCandidate;
  readonly decision: Decision;
  readonly runId: string;
}

export interface WantedAcquireGrabResult {
  readonly grabId: string;
  readonly state: string;
  readonly clientId: string | null;
}

export interface WantedAcquireDeps {
  readonly store: WantedStore;
  readonly settings?: Settings;
  readonly now: string;
  readonly runId?: string;
  readonly dryRun?: boolean;
  readonly wantedIds?: readonly string[];
  /** Ignore the retry cooldown; used by the explicit single-item route. */
  readonly force?: boolean;
  readonly search: (
    request: SearchRequest,
    options: { readonly signal?: AbortSignal },
  ) => Promise<WantedAcquireSearchResult>;
  readonly grab?: (input: WantedAcquireGrabInput) => Promise<WantedAcquireGrabResult>;
  readonly hasActiveGrab?: (wanted: WantedItem) => Promise<boolean> | boolean;
  readonly signal?: AbortSignal;
  readonly logger?: Logger;
  readonly actor?: string;
  readonly emit?: (type: string, payload: Record<string, unknown>) => void;
}

export interface WantedAcquireCandidateGrab {
  readonly grabId: string;
  readonly state: string;
  readonly clientId: string | null;
  /** The client item the grab points at, when the send proved one. */
  readonly clientItemId: string | null;
}

export interface WantedAcquireCandidatePreview {
  readonly indexerId: string;
  /** Human site name when the search supplied one; keep the id private to tooling. */
  readonly indexerName: string | null;
  readonly guid: string;
  /** Opaque candidate release id; a grab for the same candidate carries it. */
  readonly infoHash: string | null;
  readonly title: string;
  readonly sizeBytes: number | null;
  readonly seeders: number | null;
  readonly quality: WantedAcquireCandidateQuality;
  readonly rating: DecisionQuality | null;
  readonly outcome: "approved" | "rejected" | "deferred";
  readonly gate: string | null;
  readonly reason: string | null;
  /** Stable code from the first validation reason; null when there is none. */
  readonly reasonCode: Gate | null;
  /** Validator or gate source of the first reason, e.g. profile floor vs ceiling. */
  readonly reasonSource: string | null;
  /** Set by the server when a grab already exists for this candidate. */
  readonly grabbed: WantedAcquireCandidateGrab | null;
  /** True when the download client already holds a torrent with this info hash. */
  readonly inClient: boolean;
}

export interface WantedAcquireItemReport {
  readonly wantedId: string;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly mediaType: string;
  readonly outcome: (typeof ACQUIRE_OUTCOME)[keyof typeof ACQUIRE_OUTCOME];
  readonly reason: string | null;
  readonly considered: number;
  readonly approved: number;
  readonly rejected: number;
  readonly deferred: number;
  readonly decisionId: number | null;
  readonly grabId: string | null;
  readonly release: string | null;
  readonly selected: WantedAcquireCandidatePreview | null;
  readonly candidates: readonly WantedAcquireCandidatePreview[];
}

export interface WantedAcquireTotals {
  readonly processed: number;
  readonly grabbed: number;
  readonly previewed: number;
  readonly noMatch: number;
  readonly refused: number;
  readonly errors: number;
  readonly skipped: number;
}

export interface WantedAcquireReport {
  readonly wired: boolean;
  readonly reason?: string;
  readonly runId: string;
  readonly dryRun: boolean;
  readonly items: readonly WantedAcquireItemReport[];
  readonly totals: WantedAcquireTotals;
}
