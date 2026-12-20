/**
 * The one place a rater's output and validation merge become decision fields.
 *
 * The automatic pass, a manual approved decision and the evaluate route all
 * need the same pre-weight components and stored score, the same rater
 * placement fields, and the same severity-aware merge of policy validation with
 * media quality-gate reasons. Keeping the conversion here means a new rater
 * field or gate rule cannot land on one path and be forgotten on the other.
 */

import { scoreComponents, type DecisionQuality } from "../decisions.js";
import { OUTCOME, type MediaType } from "../domain.js";
import type {
  MovieCandidate,
  MusicCandidate,
  Policies,
  TvCandidate,
} from "../engine/media/index.js";
import type { MediaPolicyContract, PolicyReason, Rating, Validation } from "../engine/types.js";
import { isRecord } from "../json.js";
import { mediaQualityGateReasons } from "../media/index.js";
import type { Settings } from "../settings/specs.js";

type RatingPolicy<TCandidate> = Pick<MediaPolicyContract<TCandidate>, "rate" | "validate">;

export interface MediaCandidateEvaluation {
  readonly rating: Rating;
  readonly validation: Validation;
}

export function qualityOfRating(rating: Rating): DecisionQuality {
  return {
    raterId: rating.raterId,
    raterVersion: rating.raterVersion,
    rank: rating.rank,
    label: rating.label,
  };
}

export function combineValidation(
  policyValidation: Validation,
  reasons: readonly PolicyReason[],
): Validation {
  const all = [...policyValidation.reasons, ...reasons];
  if (all.length === 0) return policyValidation;
  const rejected = all.find((reason) => reason.severity === "reject");
  if (rejected !== undefined) {
    return { outcome: OUTCOME.rejected, gate: rejected.code, reasons: all };
  }
  return {
    outcome: OUTCOME.deferred,
    gate: all[0]?.code ?? policyValidation.gate,
    reasons: all,
  };
}

export function evaluatePolicy<TCandidate>(
  policy: RatingPolicy<TCandidate>,
  mediaType: MediaType,
  candidate: TCandidate,
  settings?: Settings,
): MediaCandidateEvaluation {
  const rating = policy.rate(candidate);
  const validation = combineValidation(
    policy.validate(candidate),
    mediaQualityGateReasons(rating, mediaType, settings),
  );
  return { rating, validation };
}

/**
 * Rate and validate one candidate against the policy for its media type, with
 * the media quality gate merged in. Policy selection and the merge live here so
 * routes and the acquisition pass cannot disagree about the outcome/gate pair.
 */
export function evaluateMediaCandidate(
  policies: Policies,
  mediaType: MediaType,
  candidate: unknown,
  settings?: Settings,
): MediaCandidateEvaluation {
  if (!isRecord(candidate)) throw new TypeError("candidate must be an object");
  if (mediaType === "tv") {
    return evaluatePolicy(policies.tv, mediaType, candidate as unknown as TvCandidate, settings);
  }
  if (mediaType === "movie") {
    return evaluatePolicy(
      policies.movie,
      mediaType,
      candidate as unknown as MovieCandidate,
      settings,
    );
  }
  return evaluatePolicy(
    policies.music,
    mediaType,
    candidate as unknown as MusicCandidate,
    settings,
  );
}

export function ratingDecisionScore(
  rating: Rating,
  settings: Settings,
  suppliedWeights?: unknown,
): { components: Record<string, number> | null; score: number | null } {
  const components = { ...rating.components };
  if (Object.keys(components).length === 0) return { components: null, score: null };
  const supplied = isRecord(suppliedWeights) ? suppliedWeights : {};
  const weights: Record<string, number> = {};
  for (const key of Object.keys(components)) {
    const suppliedWeight = supplied[key];
    if (
      suppliedWeight !== undefined &&
      (typeof suppliedWeight !== "number" || !Number.isFinite(suppliedWeight))
    ) {
      throw new TypeError(`weights.${key} must be a finite number`);
    }
    weights[key] =
      typeof suppliedWeight === "number" ? suppliedWeight : (settings.weights[key] ?? 1);
  }
  return { components, score: scoreComponents(components, weights) };
}
