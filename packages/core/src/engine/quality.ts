/**
 * The ordinal quality ladder, shared as a factory rather than a model.
 *
 * A candidate that cannot be placed gets rank -1, never a fabricated middle
 * rank. That is the whole point: an unknown quality must be visible to a
 * validator so it can be rejected, not silently outrank or underrank a known
 * one. Reports of a caller-defined ladder are not guessed at either — a key
 * the ladder does not contain is unknown.
 */

import { GATE, type Gate } from "../domain.js";
import type { LadderStep, Rater, ReasonInput, RaterResult, Validator } from "./types.js";

export const UNKNOWN_RANK = -1;
export const UNKNOWN_LABEL = "unknown";

export interface QualityRaterOptions<TCandidate> {
  id: string;
  version?: number;
  priority?: number;
  /** Worst first. The index is the rank, so inserting a step is a real change. */
  ladder: readonly LadderStep[];
  place: (candidate: TCandidate) => string | null;
}

export function createQualityRater<TCandidate>(
  options: QualityRaterOptions<TCandidate>,
): Rater<TCandidate> {
  const ranks = new Map<string, number>();
  options.ladder.forEach((step, index) => {
    if (ranks.has(step.id)) {
      throw new Error(`quality ladder ${options.id} repeats step ${step.id}`);
    }
    ranks.set(step.id, index);
  });

  return {
    id: options.id,
    version: options.version ?? 1,
    priority: options.priority,
    rate(candidate: TCandidate): RaterResult {
      const key = options.place(candidate);
      if (key === null) return { rank: UNKNOWN_RANK, label: UNKNOWN_LABEL };

      const rank = ranks.get(key);
      if (rank === undefined) return { rank: UNKNOWN_RANK, label: UNKNOWN_LABEL };
      // `ranks` was built from `options.ladder`, so this index is one of its own.
      const step = options.ladder[rank];
      return { rank, label: step?.label ?? UNKNOWN_LABEL };
    },
  };
}

export interface QualityKnownOptions<TCandidate> {
  id?: string;
  version?: number;
  priority?: number;
  place: (candidate: TCandidate) => string | null;
  code?: Gate;
  message?: string;
}

/**
 * The default rejection for an unplaceable candidate. Present in every media
 * policy, because an unknown quality that is allowed to compete is how a
 * bad release wins on size.
 */
export function qualityKnownValidator<TCandidate>(
  options: QualityKnownOptions<TCandidate>,
): Validator<TCandidate> {
  const code = options.code ?? GATE.qualityUnknown;

  return {
    id: options.id ?? "quality.known",
    version: options.version ?? 1,
    priority: options.priority,
    validate(candidate: TCandidate): readonly ReasonInput[] {
      if (options.place(candidate) !== null) return [];
      return [
        {
          code,
          severity: "reject",
          message:
            options.message ?? "quality could not be determined from the candidate",
        },
      ];
    },
  };
}
