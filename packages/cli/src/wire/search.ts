/** Indexer search results and release-name parsing. */

import type { MediaType, ProviderUnavailable } from "./common.js";

/** Search. Mirrors `packages/server/src/search.ts`; links are not part of it. */
export interface SearchReleaseView {
  id: string;
  title: string;
  sizeBytes: number | null;
  publishedAt: string | null;
  categories: readonly number[];
  indexerCategories: readonly string[];
  guid: string;
  protocol: string;
  seeders: number | null;
  peers: number | null;
  infoHash: string | null;
}

export interface SearchCandidateView {
  id: string;
  key: unknown;
  indexerCount: number;
  release: SearchReleaseView;
  origin: { indexerId: string };
  sources: readonly unknown[];
}

export interface SearchOutcomeView {
  indexerId: string;
  indexerName: string;
  /** The 1-based tier that asked this indexer. */
  tier: number;
  status: string;
  /** What the adapter answered with, before the merge cap. */
  releaseCount: number;
  /** How much of `releaseCount` the merge cap cut; null when nothing was cut. */
  droppedCount: number | null;
  durationMs: number;
  errorKind: string | null;
  error: string | null;
}

export type SearchTierStatus = "answered" | "empty" | "not-reached" | "deadline";
export type SearchSkipReason =
  | "not-in-tiers"
  | "later-tier-not-reached"
  | "deadline-exceeded";

/** One planned tier's result in the search report. */
export interface SearchTierResult {
  tier: number;
  status: SearchTierStatus;
  indexerIds: string[];
  candidateCount: number;
  answeredByTier: number | null;
}

/** One enabled site that was not asked, with the reason and tier context. */
export interface SearchSkippedSite {
  indexerId: string;
  indexerName: string;
  reason: SearchSkipReason;
  setting: string | null;
  tier: number | null;
}

/** The tier decision attached to every search response. */
export interface SearchRoutingReport {
  mediaType: MediaType | null;
  setting: string | null;
  configured: boolean;
  tiers: SearchTierResult[];
  unmatched: string[];
  skipped: SearchSkippedSite[];
}

export interface SearchResponse {
  candidates: SearchCandidateView[];
  outcomes: SearchOutcomeView[];
  deadlineExceeded: boolean;
  counts: {
    indexers: number;
    answered: number;
    refused: number;
    failed: number;
    timedOut: number;
    candidates: number;
  };
  routing: SearchRoutingReport;
  note?: string;
  /** Configured indexers that could not be reached; absent when all answered. */
  unavailable?: ProviderUnavailable[];
}

/** Release-name parsing. Mirrors `packages/server/src/parse.ts`. */
export interface ParseResponse {
  input: { name: string; directory?: string; seasonFolder?: number };
  ok: boolean;
  release?: Record<string, unknown>;
  confidence?: number;
  reason?: string;
  detail?: string;
}
