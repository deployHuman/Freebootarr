import type { Decision, MediaType, Outcome, Severity } from "./decisions-events";

/** One media type's switch, domains and counts, as `GET /api/media` reports it. */
export interface MediaQualityGate {
  profile: string;
  ceiling: string;
  cutoff: string;
  upgradeAllowed: boolean;
}

export interface MediaRow {
  mediaType: MediaType;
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
  enabled: MediaType[];
  count: number;
}

export interface Rating {
  raterId: string;
  raterVersion: number;
  rank: number;
  label: string;
  components: Record<string, number>;
}

export interface Validation {
  outcome: Outcome;
  gate: string | null;
  reasons: PolicyReason[];
}

export interface PolicyReason {
  code: string;
  severity: Severity;
  message: string;
  source: string;
}

export interface Evaluation {
  rating: Rating;
  validation: Validation;
  decision?: Decision;
}
