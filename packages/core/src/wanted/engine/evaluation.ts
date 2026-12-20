/**
 * Candidate evaluation: identify, gate, rate, score and validate one candidate.
 *
 * A candidate that cannot be evaluated becomes a row with a gate rather than
 * aborting the other candidates. A missing weight is the exception: it is a
 * configuration error and aborts the run.
 */

import { GATE, OUTCOME, type Gate } from "../../domain.js";
import type { DecisionQuality, DecisionReason } from "../../decisions.js";
import type { Validation } from "../../engine/types.js";
import { messageOf } from "../../errors.js";
import { scoreComponents } from "../../score.js";
import {
  missingRequirements,
  type SubjectIdentity,
  type SubjectPolicyOracle,
  type WantedDomain,
} from "../types.js";
import type { Evaluated } from "./types.js";

export function formatScore(value: number): string {
  return Number(value.toFixed(4)).toString();
}

function rejection(
  code: Gate,
  message: string,
  source: string,
  subject: SubjectIdentity,
): Pick<Evaluated, "outcome" | "gate" | "reasons" | "reason" | "validation"> & {
  subjectId: string;
  subjectName: string;
} {
  return {
    subjectId: subject.subjectId,
    subjectName: subject.subjectName,
    outcome: OUTCOME.rejected,
    gate: code,
    reasons: [{ code, severity: "reject", message, source }],
    reason: null,
    validation: null,
  };
}

export function identifySafely(
  domain: WantedDomain<unknown>,
  candidate: unknown,
  sourceId: string,
  candidateIndex: number,
): { identity: SubjectIdentity; error: string | null } {
  try {
    const identity = domain.identify(candidate);
    if (typeof identity.subjectId !== "string" || identity.subjectId.trim().length === 0) {
      throw new TypeError("identity has an empty subject id");
    }
    const subjectName = typeof identity.subjectName === "string" ? identity.subjectName : "";
    return { identity: { subjectId: identity.subjectId, subjectName }, error: null };
  } catch (error) {
    return {
      identity: {
        subjectId: `unidentified:${sourceId}:${candidateIndex}`,
        subjectName: "",
      },
      error: messageOf(error),
    };
  }
}

export function deferReason(code: Gate, message: string): DecisionReason {
  return { code, severity: "defer", message, source: "wanted:engine" };
}

export function compareCandidates(left: Evaluated, right: Evaluated): number {
  const leftScore = left.score ?? 0;
  const rightScore = right.score ?? 0;
  if (leftScore !== rightScore) return rightScore - leftScore;
  // Policy priority and favourite only break equal-score ties: they never lift a
  // candidate over the score floor or override a validator.
  if (left.priority !== right.priority) return right.priority - left.priority;
  if (left.favourite !== right.favourite) return left.favourite ? -1 : 1;
  if (left.key !== right.key) return left.key < right.key ? -1 : 1;
  if (left.sourceIndex !== right.sourceIndex) return left.sourceIndex - right.sourceIndex;
  return left.candidateIndex - right.candidateIndex;
}

export async function evaluateCandidate(
  domain: WantedDomain<unknown>,
  candidate: unknown,
  sourceId: string,
  sourceIndex: number,
  candidateIndex: number,
  policy: ReturnType<WantedDomain<unknown>["createPolicy"]>,
  weights: Record<string, number>,
  floor: number,
  policyFor?: SubjectPolicyOracle,
): Promise<Evaluated> {
  const { identity, error: identityError } = identifySafely(
    domain,
    candidate,
    sourceId,
    candidateIndex,
  );

  const base: Omit<Evaluated, "subjectId" | "subjectName" | "key" | "outcome"> = {
    sourceIndex,
    sourceId,
    candidateIndex,
    candidate,
    gate: null,
    reasons: [],
    reason: null,
    components: null,
    score: null,
    quality: null,
    validation: null,
    promoted: false,
    priority: 0,
    favourite: false,
  };
  const withIdentity = (
    result: Pick<Evaluated, "outcome" | "gate" | "reasons" | "reason" | "validation"> & {
      subjectId: string;
      subjectName: string;
    },
  ): Evaluated => ({
    ...base,
    ...result,
    key: result.subjectId,
  });

  let key = identity.subjectId;
  try {
    if (domain.key !== undefined) {
      const custom = domain.key(candidate);
      if (typeof custom !== "string" || custom.trim().length === 0) {
        throw new TypeError("domain.key returned an empty key");
      }
      key = custom;
    }
  } catch (error) {
    return withIdentity(
      rejection(GATE.identity, `could not key candidate: ${messageOf(error)}`, "wanted:engine", identity),
    );
  }

  let missing: string[];
  try {
    missing = missingRequirements(domain.require, candidate);
  } catch (error) {
    return {
      ...withIdentity(
        rejection(
          GATE.identity,
          `could not check the requirement: ${messageOf(error)}`,
          "wanted:requirements",
          identity,
        ),
      ),
      key,
    };
  }
  if (missing.length > 0) {
    const label = missing.length === 1 ? "field" : "fields";
    return {
      ...withIdentity(
        rejection(
          GATE.namePlausibility,
          `missing required ${label}: ${missing.join(", ")}`,
          "wanted:requirements",
          identity,
        ),
      ),
      key,
    };
  }

  if (identityError !== null) {
    return {
      ...withIdentity(rejection(GATE.identity, identityError, "wanted:engine", identity)),
      key,
    };
  }

  if (policyFor !== undefined) {
    let view;
    try {
      view = await policyFor.forSubject({
        mediaType: domain.mediaType,
        subjectKind: domain.subjectKind,
        subjectId: identity.subjectId,
      });
    } catch (error) {
      return {
        ...withIdentity(
          rejection(
            GATE.identity,
            `policy check failed: ${messageOf(error)}`,
            "wanted:policy",
            identity,
          ),
        ),
        key,
      };
    }
    if (view !== null) {
      base.priority = view.priority;
      base.favourite = view.favourite;
      if (view.tracking === "never" || view.tracking === "owned") {
        const name = identity.subjectName.length > 0 ? identity.subjectName : identity.subjectId;
        const message =
          view.tracking === "never"
            ? `${name} is marked never: excluded from discovery and auto-add`
            : `${name} is marked owned: automatic pursuit is off`;
        return {
          ...withIdentity(rejection(GATE.blockedSubject, message, "wanted:policy", identity)),
          key,
        };
      }
    }
  }

  if (domain.ownership !== undefined) {
    try {
      if (await domain.ownership.owned(candidate)) {
        const name = identity.subjectName.length > 0 ? identity.subjectName : identity.subjectId;
        return {
          ...withIdentity(
            rejection(GATE.alreadyOwned, `${name} is already owned`, "wanted:ownership", identity),
          ),
          key,
        };
      }
    } catch (error) {
      return {
        ...withIdentity(
          rejection(
            GATE.identity,
            `ownership check failed: ${messageOf(error)}`,
            "wanted:ownership",
            identity,
          ),
        ),
        key,
      };
    }
  }

  let rating;
  try {
    rating = policy.rate(candidate);
  } catch (error) {
    return {
      ...withIdentity(
        rejection(GATE.identity, `could not rate candidate: ${messageOf(error)}`, "wanted:policy", identity),
      ),
      key,
    };
  }

  const components =
    Object.keys(rating.components).length === 0 ? null : { ...rating.components };
  // A missing weight is a configuration error, not a candidate failure: let it
  // abort the run rather than quietly record every candidate as unrated.
  const score = components === null ? null : scoreComponents(components, weights);
  const quality: DecisionQuality = {
    raterId: rating.raterId,
    raterVersion: rating.raterVersion,
    rank: rating.rank,
    label: rating.label,
  };

  let validation: Validation;
  try {
    validation = policy.validate(candidate);
  } catch (error) {
    return {
      ...withIdentity(
        rejection(
          GATE.identity,
          `could not validate candidate: ${messageOf(error)}`,
          "wanted:policy",
          identity,
        ),
      ),
      key,
    };
  }

  const evaluated: Evaluated = {
    ...base,
    subjectId: identity.subjectId,
    subjectName: identity.subjectName,
    key,
    outcome: OUTCOME.published,
    gate: null,
    reasons: [],
    reason: null,
    components,
    score,
    quality,
    validation,
  };

  if (score !== null && score < floor) {
    evaluated.outcome = OUTCOME.below_floor;
    evaluated.gate = null;
    evaluated.reasons = [];
    evaluated.reason = `score ${formatScore(score)} is below the floor ${formatScore(floor)}`;
    return evaluated;
  }

  if (validation.outcome === OUTCOME.rejected) {
    evaluated.outcome = OUTCOME.rejected;
    evaluated.gate = validation.gate ?? validation.reasons[0]?.code ?? GATE.identity;
    evaluated.reasons = validation.reasons.map((reason) => ({ ...reason }));
    return evaluated;
  }

  if (validation.outcome === OUTCOME.deferred) {
    evaluated.outcome = OUTCOME.deferred;
    evaluated.gate = validation.gate ?? validation.reasons[0]?.code ?? GATE.identity;
    evaluated.reasons = validation.reasons.map((reason) => ({ ...reason }));
    return evaluated;
  }

  return evaluated;
}
