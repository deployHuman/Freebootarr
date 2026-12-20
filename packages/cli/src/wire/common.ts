/** Payloads every client reads first: health, the API index, the feature matrix and the media switches. */

/** The three media types, mirrored from core's `MEDIA_TYPES`. */
export type MediaType = "music" | "movie" | "tv";

/** A configured provider the route could not build, and why. */
export interface ProviderUnavailable {
  providerId: string;
  reason: string;
}

export interface HealthPayload {
  ok: boolean;
  schema: number;
  version?: string;
  build?: string;
  commit?: string;
  [key: string]: unknown;
}

export interface ApiIndex {
  name?: string;
  schema?: number;
  endpoints?: string[];
  [key: string]: unknown;
}

export type FeatureStatus = "ready" | "partial" | "planned";

export interface Feature {
  id: string;
  area: string;
  label: string;
  status: FeatureStatus;
  summary: string;
  blockedBy?: string;
  route?: string;
  doc?: string;
}

export interface FeatureCounts {
  ready: number;
  partial: number;
  planned: number;
}

export interface FeaturesResponse {
  counts: FeatureCounts;
  features: Feature[];
  /**
   * The page bounds every list route clamps to. Optional because a deployed
   * client may be talking to a server older than the field; a client that
   * requires it would crash against the previous release.
   */
  limits?: { defaultLimit: number; maxLimit: number };
  /** The reconnect cadence the event stream sends as an SSE `retry:` directive. */
  stream?: { retryMs: number };
}

export interface MediaQualityGate {
  profile: string;
  ceiling: string;
  cutoff: string;
  upgradeAllowed: boolean;
}

/** One media type's switch, domains and counts, as `GET /api/media` reports it. */
export interface MediaRow {
  mediaType: string;
  enabled: boolean;
  /** Whether acquisition is on; absent from an older server. */
  acquire?: boolean;
  /** The quality gate a wanted item is judged against; absent from an older server. */
  quality?: MediaQualityGate;
  /** Wanted-domain ids registered for this type. */
  domains: string[];
  /** Library rows of this type; reported even when the type is disabled. */
  library: number;
  /** Wanted rows of this type; reported even when the type is disabled. */
  wanted: number;
  /** Declared settings leaves carrying this type's scope. */
  settings: number;
}

export interface MediaResponse {
  media: MediaRow[];
  enabled: string[];
  count: number;
}

/** The paging envelope every paged list returns. */
export interface PageInfo {
  limit: number;
  offset: number;
  total: number;
  returned: number;
}
