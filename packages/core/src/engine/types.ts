/**
 * Policy seams, not a shared media model.
 *
 * The three media types share the *record* of a decision, not the rules that
 * produce it. A rater is an ordinal quality ladder (higher is better, -1 is
 * "unknown"); a scorer adds an independent component in 0..1; a validator
 * returns reasons and can only ever add them.
 *
 * Splitting those three is what makes a new rater or scorer installable
 * without editing the others: a plugin replaces a ladder by priority, adds a
 * component by name, or adds a rule as a reason. Nothing can silently remove
 * another plugin's rejection.
 */

import type { Gate, MediaType } from "../domain.js";

export type Severity = "reject" | "defer";

export interface PolicyReason {
  readonly code: Gate;
  readonly severity: Severity;
  readonly message: string;
  /** Filled in by the registry from the validator id; never self-reported. */
  readonly source: string;
}

/** A validator cannot choose its own attribution. */
export type ReasonInput = Omit<PolicyReason, "source">;

export interface LadderStep {
  readonly id: string;
  readonly label: string;
}

export interface RaterResult {
  /** Ordinal position in the ladder; -1 when the candidate cannot be placed. */
  readonly rank: number;
  readonly label: string;
}

export interface Rating {
  readonly raterId: string;
  readonly raterVersion: number;
  readonly rank: number;
  readonly label: string;
  readonly components: Readonly<Record<string, number>>;
}

export interface Rater<TCandidate> {
  readonly id: string;
  readonly version: number;
  /** Higher wins; ties are broken by id so the winner is deterministic. */
  readonly priority?: number | undefined;
  rate(candidate: TCandidate): RaterResult;
}

export interface Scorer<TCandidate> {
  readonly id: string;
  readonly version: number;
  /** Unique within one media policy; two scorers cannot own one component. */
  readonly component: string;
  readonly priority?: number | undefined;
  /** Must return a finite number in 0..1. */
  score(candidate: TCandidate): number;
}

export interface Validator<TCandidate> {
  readonly id: string;
  readonly version: number;
  readonly priority?: number | undefined;
  validate(candidate: TCandidate): readonly ReasonInput[];
}

export interface Validation {
  readonly outcome: "approved" | "deferred" | "rejected";
  readonly gate: Gate | null;
  readonly reasons: readonly PolicyReason[];
}

export interface MediaPolicyContract<TCandidate> {
  readonly mediaType: MediaType;
  registerRater(rater: Rater<TCandidate>): this;
  registerScorer(scorer: Scorer<TCandidate>): this;
  registerValidator(validator: Validator<TCandidate>): this;
  raters(): readonly Rater<TCandidate>[];
  scorers(): readonly Scorer<TCandidate>[];
  validators(): readonly Validator<TCandidate>[];
  activeRater(): Rater<TCandidate> | null;
  rate(candidate: TCandidate): Rating;
  validate(candidate: TCandidate): Validation;
}
