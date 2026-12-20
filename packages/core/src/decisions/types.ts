import type { Action, Gate, MediaType, Outcome } from "../domain.js";

export interface DecisionReason {
  code: Gate;
  severity: "reject" | "defer";
  message: string;
  source?: string | null;
}

/** The rater's placement, kept with its provenance so a rank stays interpretable. */
export interface DecisionQuality {
  raterId: string;
  raterVersion: number;
  /** -1 when the rater could not place the candidate. */
  rank: number;
  label: string;
}

/**
 * The release a decision judged, as the indexer described it.
 *
 * `infoHash` is declared rather than derived here because a magnet may be the
 * only place an old item publishes it; the caller that has the full `Release`
 * passes `infoHashOf(release)`, so the magnet rule stays in one module.
 */
export interface ReleaseIdentityInput {
  readonly indexerId: string;
  readonly guid?: string | null;
  readonly infoHash?: string | null;
  readonly sizeBytes?: number | null;
}

/** Which tier supplied the key; `none` means the release cannot be deduped. */
export type ReleaseIdentityTier = "info-hash" | "guid" | "none";

/**
 * The normalised release a decision judged.
 *
 * `identity` is the stable ledger key: the info hash when there is one (two
 * indexers naming the same swarm name the same release), otherwise
 * `indexerId:guid` — a guid alone is the site's string and never crosses
 * indexers. When neither exists the identity is null, which is *unknown*, not
 * a wildcard: see `releaseLedgerVerdict`.
 */
export interface ReleaseIdentity {
  readonly indexerId: string;
  readonly guid: string | null;
  readonly infoHash: string | null;
  readonly sizeBytes: number | null;
  readonly identityTier: ReleaseIdentityTier;
  readonly identity: string | null;
}

export interface DecisionInput {
  at?: string;
  mediaType: MediaType;
  subjectKind: string;
  subjectId: string;
  subjectName?: string;
  action: Action;
  outcome: Outcome;
  // Each nullable field also accepts an explicit `undefined`: the routes build
  // this from a request body and a validation result, both of which may simply
  // not have the field. The store writes `?? null` and treats both the same.
  gate?: Gate | null | undefined;
  reasons?: readonly DecisionReason[] | null | undefined;
  quality?: DecisionQuality | null | undefined;
  components?: Record<string, number> | null | undefined;
  score?: number | null | undefined;
  reason?: string | null | undefined;
  runId?: string | null | undefined;
  /** The release this decision judged, when it judged one. */
  release?: ReleaseIdentityInput | null | undefined;
}

export interface Decision {
  id: number;
  at: string;
  mediaType: MediaType;
  subjectKind: string;
  subjectId: string;
  subjectName: string;
  action: Action;
  outcome: Outcome;
  gate: Gate | null;
  reasons: DecisionReason[] | null;
  quality: DecisionQuality | null;
  components: Record<string, number> | null;
  score: number | null;
  reason: string | null;
  runId: string | null;
  release: ReleaseIdentity | null;
}
