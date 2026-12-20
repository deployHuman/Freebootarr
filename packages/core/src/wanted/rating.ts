/**
 * The one place a rater's output becomes decision fields.
 *
 * The automatic pass and a manual approved decision both need the same
 * pre-weight components and stored score, and both store the rater's placement
 * the same way. Keeping the conversion here means a new rater field cannot
 * land on one path and be forgotten on the other.
 */

import { scoreComponents, type DecisionQuality } from "../decisions.js";
import type { Rating } from "../engine/types.js";
import type { Settings } from "../settings/specs.js";

export function qualityOfRating(rating: Rating): DecisionQuality {
  return {
    raterId: rating.raterId,
    raterVersion: rating.raterVersion,
    rank: rating.rank,
    label: rating.label,
  };
}

export function ratingDecisionScore(
  rating: Rating,
  settings: Settings,
): { components: Record<string, number> | null; score: number | null } {
  const components = { ...rating.components };
  if (Object.keys(components).length === 0) return { components: null, score: null };
  const weights: Record<string, number> = {};
  for (const key of Object.keys(components)) weights[key] = settings.weights[key] ?? 1;
  return { components, score: scoreComponents(components, weights) };
}
