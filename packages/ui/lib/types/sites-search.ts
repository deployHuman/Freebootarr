import type { MediaType } from "./decisions-events";

/** One site row, as `GET /api/sites` returns it. */
export interface SiteRow {
  id: string;
  name: string;
  implementation: string;
  implementationLabel: string | null;
  enabled: boolean;
  archived: boolean;
  available: boolean;
  unavailableReason: string | null;
  protocol: string | null;
  privacy: string | null;
  catalogueId: string | null;
  requiresDefinition: boolean;
  suggestedDomains: string[];
  settings: Record<string, unknown>;
  hasSecrets: boolean;
  updatedAt: string;
  /** Present only for `?capabilities=true`; the list does not probe by default. */
  capabilitiesStatus?: IndexerCapabilitiesReport;
}

/** The capability snapshot the process holds, a stateless adapter's declaration, or `none`. */
export interface IndexerCapabilitiesReport {
  status: "fresh" | "stale" | "declared" | "none";
  capabilities: IndexerCapabilitiesView | null;
  /** Epoch ms of the last successful fetch; null for `declared` and `none`. */
  fetchedAt: number | null;
  lastError: string | null;
}

/** One canonical indexer category, derived from the core tree. */
export interface CategoryOptionView {
  id: number;
  name: string;
  label: string;
  parent: number | null;
  mediaType: MediaType | null;
}

export interface SitesResponse {
  sites: SiteRow[];
  count: number;
  /** The canonical category catalogue the Settings picker reads. */
  categories: CategoryOptionView[];
  /** The existing per-row probe; the list never fans out to a tracker. */
  probe: { method: string; path: string; note: string };
  search: { method: string; path: string };
}

/** The capabilities a caps document declares, projected onto our vocabulary. */
export interface IndexerCapabilitiesView {
  modes: Record<string, boolean>;
  parameters: string[];
  limits: { max: number; default: number };
  categories: number[];
  /** Whether the tracker can page: `offset` means a later page is reachable. */
  pagination?: "offset" | "none";
}

/** `POST /api/providers/:id/test`, narrowed to the indexer answer. */
export interface IndexerProbeResponse {
  result: {
    ok: boolean;
    providerId: string;
    kind: string | null;
    code?: string;
    message?: string;
    protocol?: string;
    privacy?: string;
    capabilities?: IndexerCapabilitiesView;
    elapsedMs?: number;
    retryAfterMs?: number | null;
  };
}

/** One indexer's receipt in `GET /api/search`; never a URL. */
export interface SearchOutcomeView {
  indexerId: string;
  indexerName: string;
  /** The 1-based search tier that dispatched this site. */
  tier: number;
  status: "ok" | "refused" | "timeout" | "failed";
  /** What the adapter answered with, before the merge cap. */
  releaseCount: number;
  /** How much of `releaseCount` the merge cap cut; null when nothing was cut. */
  droppedCount: number | null;
  durationMs: number;
  errorKind: string | null;
  error: string | null;
}

export interface SearchReleaseView {
  id: string;
  title: string;
  sizeBytes: number | null;
  publishedAt: string | null;
  categories: number[];
  indexerCategories: readonly string[];
  guid: string;
  protocol: string;
  seeders: number | null;
  peers: number | null;
  infoHash: string | null;
}

export type SearchTierStatus = "answered" | "empty" | "not-reached" | "deadline";

export type SearchSkipReason = "not-in-tiers" | "later-tier-not-reached" | "deadline-exceeded";

/** One tier's receipt in a routed search. */
export interface SearchTierResult {
  tier: number;
  status: SearchTierStatus;
  indexerIds: string[];
  candidateCount: number;
  answeredByTier: number | null;
}

/** One enabled site a media type's tier setting left out of a search. */
export interface SearchSkippedSite {
  indexerId: string;
  indexerName: string;
  reason: SearchSkipReason;
  setting: string | null;
  tier: number | null;
}

/** The tiering decision a typed search response carries. */
export interface SearchRoutingReport {
  mediaType: MediaType | null;
  setting: string | null;
  configured: boolean;
  tiers: SearchTierResult[];
  /** Configured ids that matched no enabled site. */
  unmatched: string[];
  skipped: SearchSkippedSite[];
}

export interface SearchResponse {
  candidates: {
    id: string;
    key: { tier: string; value: string };
    indexerCount: number;
    release: SearchReleaseView;
    origin: { indexerId: string };
    sources: {
      indexerId: string;
      indexerName: string;
      guid: string;
      seeders: number | null;
      sizeBytes: number | null;
      publishedAt: string | null;
    }[];
  }[];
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
  unavailable?: { providerId: string; reason: string }[];
  note?: string;
}
