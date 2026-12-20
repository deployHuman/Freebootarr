/**
 * One registry per media type.
 *
 * Registration is the plugin seam: a module receives the policy for its media
 * type and adds a rater, scorer or validator. The rules here are deliberately
 * strict, because a plugin's mistakes must fail at registration or at the
 * first decision, not corrupt a score quietly:
 *
 * - ids are unique per kind and deterministic tie-breaks make the winner stable;
 * - one scorer owns one component, so `Σ wᵢ·cᵢ` is never ambiguous;
 * - a validator's reasons are attributed to it, and reasons are only added;
 * - an out-of-range score is an error, never coerced to zero.
 */

import { MEDIA_TYPES, OUTCOME, isGate, type MediaType } from "../domain.js";
import { requireIdentifier, requirePositiveInteger } from "../validators.js";
import type {
  MediaPolicyContract,
  PolicyReason,
  Rater,
  Rating,
  ReasonInput,
  Scorer,
  Validation,
  Validator,
} from "./types.js";

const SEVERITIES = ["reject", "defer"] as const;

function requirePriority(value: unknown, field: string): number {
  if (value === undefined) return 0;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError(`${field} must be a finite number`);
  }
  return value;
}

/** Highest priority first, then id, so equal priorities never race. */
function ordered<T extends { readonly id: string; readonly priority?: number | undefined }>(
  items: readonly T[],
): T[] {
  return [...items].sort((left, right) => {
    const priority = (right.priority ?? 0) - (left.priority ?? 0);
    if (priority !== 0) return priority;
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });
}

export class MediaPolicy<TCandidate> implements MediaPolicyContract<TCandidate> {
  readonly mediaType: MediaType;

  private readonly raterList: Rater<TCandidate>[] = [];
  private readonly scorerList: Scorer<TCandidate>[] = [];
  private readonly validatorList: Validator<TCandidate>[] = [];

  constructor(mediaType: MediaType) {
    if (!(MEDIA_TYPES as readonly string[]).includes(mediaType)) {
      throw new TypeError(
        `mediaType must be one of ${MEDIA_TYPES.join(", ")} (got ${String(mediaType)})`,
      );
    }
    this.mediaType = mediaType;
  }

  registerRater(rater: Rater<TCandidate>): this {
    requireIdentifier(rater.id, "rater.id");
    requirePositiveInteger(rater.version, "rater.version");
    requirePriority(rater.priority, "rater.priority");
    if (typeof rater.rate !== "function") throw new TypeError("rater.rate must be a function");
    if (this.raterList.some((existing) => existing.id === rater.id)) {
      throw new Error(`a rater with id ${rater.id} is already registered for ${this.mediaType}`);
    }
    this.raterList.push(rater);
    return this;
  }

  registerScorer(scorer: Scorer<TCandidate>): this {
    requireIdentifier(scorer.id, "scorer.id");
    requirePositiveInteger(scorer.version, "scorer.version");
    requirePriority(scorer.priority, "scorer.priority");
    requireIdentifier(scorer.component, "scorer.component");
    if (typeof scorer.score !== "function") throw new TypeError("scorer.score must be a function");
    if (this.scorerList.some((existing) => existing.id === scorer.id)) {
      throw new Error(`a scorer with id ${scorer.id} is already registered for ${this.mediaType}`);
    }
    if (this.scorerList.some((existing) => existing.component === scorer.component)) {
      throw new Error(
        `component ${scorer.component} is already produced by another scorer; ` +
          `one component has one owner`,
      );
    }
    this.scorerList.push(scorer);
    return this;
  }

  registerValidator(validator: Validator<TCandidate>): this {
    requireIdentifier(validator.id, "validator.id");
    requirePositiveInteger(validator.version, "validator.version");
    requirePriority(validator.priority, "validator.priority");
    if (typeof validator.validate !== "function") {
      throw new TypeError("validator.validate must be a function");
    }
    if (this.validatorList.some((existing) => existing.id === validator.id)) {
      throw new Error(
        `a validator with id ${validator.id} is already registered for ${this.mediaType}`,
      );
    }
    this.validatorList.push(validator);
    return this;
  }

  raters(): readonly Rater<TCandidate>[] {
    return ordered(this.raterList);
  }

  scorers(): readonly Scorer<TCandidate>[] {
    return ordered(this.scorerList);
  }

  validators(): readonly Validator<TCandidate>[] {
    return ordered(this.validatorList);
  }

  activeRater(): Rater<TCandidate> | null {
    return this.raters()[0] ?? null;
  }

  rate(candidate: TCandidate): Rating {
    const rater = this.activeRater();
    if (rater === null) {
      throw new Error(`no rater is registered for ${this.mediaType}`);
    }

    const placed = rater.rate(candidate);
    if (!Number.isInteger(placed.rank) || placed.rank < -1) {
      throw new TypeError(
        `rater ${rater.id} returned an invalid rank ${String(placed.rank)}; ` +
          `expected -1 or a non-negative integer`,
      );
    }
    if (typeof placed.label !== "string" || placed.label.length === 0) {
      throw new TypeError(`rater ${rater.id} returned an empty label`);
    }

    const components: Record<string, number> = {};
    for (const scorer of this.scorers()) {
      const value = scorer.score(candidate);
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
        throw new TypeError(
          `scorer ${scorer.id} returned ${String(value)}; expected a finite number in 0..1`,
        );
      }
      components[scorer.component] = value;
    }

    return {
      raterId: rater.id,
      raterVersion: rater.version,
      rank: placed.rank,
      label: placed.label,
      components,
    };
  }

  validate(candidate: TCandidate): Validation {
    const reasons: PolicyReason[] = [];

    for (const validator of this.validators()) {
      for (const reason of validator.validate(candidate)) {
        requireReason(reason, validator.id);
        reasons.push({ ...reason, source: validator.id });
      }
    }

    if (reasons.length === 0) {
      return { outcome: OUTCOME.approved, gate: null, reasons: [] };
    }

    const rejected = reasons.find((reason) => reason.severity === "reject");
    if (rejected !== undefined) return { outcome: OUTCOME.rejected, gate: rejected.code, reasons };
    // A deferred outcome still names the first reason as its gate, so a validator
    // that returned no reason at all is a programming error rather than a decision.
    const first = reasons[0];
    if (first === undefined) {
      // Unreachable: `reasons.length === 0` returned above. Kept because the type
      // says so, and a decision without a reason must never travel as `undefined`.
      throw new Error("a deferred decision must name a reason");
    }
    return { outcome: OUTCOME.deferred, gate: first.code, reasons };
  }
}

function requireReason(reason: ReasonInput, validatorId: string): void {
  if (reason === null || typeof reason !== "object") {
    throw new TypeError(`validator ${validatorId} returned a non-object reason`);
  }
  if (!isGate(reason.code)) {
    throw new TypeError(`validator ${validatorId} returned an unknown gate ${String(reason.code)}`);
  }
  if (!(SEVERITIES as readonly string[]).includes(reason.severity)) {
    throw new TypeError(
      `validator ${validatorId} returned an unknown severity ${String(reason.severity)}`,
    );
  }
  if (typeof reason.message !== "string" || reason.message.trim().length === 0) {
    throw new TypeError(`validator ${validatorId} returned a reason without a message`);
  }
}
