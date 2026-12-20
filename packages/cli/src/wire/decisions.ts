/** The comparator's verdicts: decisions, ratings, why a release was refused, and the policies that judge. */

export interface DecisionReason {
  code: string;
  severity: string;
  message: string;
  source?: string | null;
}

export interface DecisionQuality {
  raterId: string;
  raterVersion: number;
  rank: number;
  label: string;
}

/** The release a decision judged, when the caller supplied it. */
export interface DecisionRelease {
  indexerId: string;
  guid: string | null;
  infoHash: string | null;
  sizeBytes: number | null;
  identityTier: "hash" | "guid" | "none";
  identity: string | null;
}

export interface Decision {
  id: number;
  at: string;
  mediaType: string;
  subjectKind: string;
  subjectId: string;
  subjectName: string;
  action: string;
  outcome: string;
  gate: string | null;
  reasons: DecisionReason[] | null;
  quality: DecisionQuality | null;
  /** Null when the decision was recorded before a release identity was known. */
  release: DecisionRelease | null;
  components: Record<string, number> | null;
  score: number | null;
  reason: string | null;
  runId: string | null;
}

export interface DecisionListResponse {
  decisions: Decision[];
}

export interface DecisionResponse {
  decision: Decision;
}

export interface Rating extends DecisionQuality {
  components: Record<string, number>;
}

export interface Validation {
  outcome: string;
  gate: string | null;
  reasons: DecisionReason[];
}

export interface EvaluationResponse {
  rating: Rating;
  validation: Validation;
  decision?: Decision;
}

/** A rater or validator registration: which implementation, at what priority. */
export interface PolicyRegistration {
  id: string;
  version: number;
  priority: number;
}

export interface MediaPolicyView {
  mediaType: string;
  activeRater: string | null;
  raters: PolicyRegistration[];
  scorers: { id: string; version: number; component: string; priority: number }[];
  validators: PolicyRegistration[];
}

export interface PoliciesResponse {
  policies: MediaPolicyView[];
}

/** The comparator, as data. Mirrors `packages/server/src/decide.ts`. */
export interface ComparatorResponse {
  steps: { index: number; step: string }[];
  note: string;
}
