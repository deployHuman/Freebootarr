import {
  MEDIA_TYPES,
  ACTIONS,
  OUTCOMES,
  GATES,
  OUTCOME,
  isAction,
  isGate,
  isMediaType,
  isOutcome,
  type Action,
  type Gate,
  type MediaType,
  type Outcome,
} from "../domain.js";
import { isRecord } from "../json.js";
import { optionalText, requireText } from "../validators.js";
import { validateComponents } from "./components.js";
import { normaliseRelease } from "./release.js";
import type {
  DecisionInput,
  DecisionQuality,
  DecisionReason,
  ReleaseIdentity,
} from "./types.js";

export interface NormalisedDecision {
  at: string;
  mediaType: MediaType;
  subjectKind: string;
  subjectId: string;
  subjectName: string;
  action: Action;
  outcome: Outcome;
  gate: Gate | null;
  reasons: DecisionReason[];
  reasonsJson: string | null;
  quality: DecisionQuality | null;
  qualityJson: string | null;
  components: Record<string, number> | null;
  componentsJson: string | null;
  score: number | null;
  reason: string | null;
  runId: string | null;
  release: ReleaseIdentity | null;
}

export function enumValue<T extends string>(
  value: unknown,
  guard: (candidate: unknown) => candidate is T,
  field: string,
  allowed: readonly T[],
): T {
  if (!guard(value)) {
    throw new TypeError(
      `${field} must be one of ${allowed.join(", ")} (got ${String(value)})`,
    );
  }
  return value;
}

const SEVERITIES = ["reject", "defer"] as const;
type Severity = (typeof SEVERITIES)[number];

function isSeverity(value: unknown): value is Severity {
  return value === "reject" || value === "defer";
}

export function normaliseReasons(value: unknown): DecisionReason[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new TypeError("reasons must be an array");

  return value.map((entry, index) => {
    if (!isRecord(entry)) {
      throw new TypeError(`reasons[${index}] must be an object`);
    }
    return {
      code: enumValue(entry.code, isGate, `reasons[${index}].code`, GATES),
      severity: enumValue(
        entry.severity,
        isSeverity,
        `reasons[${index}].severity`,
        SEVERITIES,
      ),
      message: requireText(entry.message, `reasons[${index}].message`),
      source: optionalText(entry.source, `reasons[${index}].source`),
    };
  });
}

export function normaliseQuality(value: unknown): DecisionQuality | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) throw new TypeError("quality must be an object");

  const raterVersion = value.raterVersion;
  if (typeof raterVersion !== "number" || !Number.isInteger(raterVersion) || raterVersion < 1) {
    throw new TypeError("quality.raterVersion must be a positive integer");
  }

  const rank = value.rank;
  if (typeof rank !== "number" || !Number.isInteger(rank) || rank < -1) {
    throw new TypeError("quality.rank must be an integer greater than or equal to -1");
  }

  return {
    raterId: requireText(value.raterId, "quality.raterId"),
    raterVersion,
    rank,
    label: requireText(value.label, "quality.label"),
  };
}

export function normalise(input: DecisionInput): NormalisedDecision {
  if (!isRecord(input)) throw new TypeError("a decision must be an object");

  const mediaType = enumValue(input.mediaType, isMediaType, "mediaType", MEDIA_TYPES);
  const action = enumValue(input.action, isAction, "action", ACTIONS);
  const outcome = enumValue(input.outcome, isOutcome, "outcome", OUTCOMES);
  let gate = input.gate == null ? null : enumValue(input.gate, isGate, "gate", GATES);
  const reasons = normaliseReasons(input.reasons);
  const quality = normaliseQuality(input.quality);

  if (reasons.length > 0) {
    if (outcome !== OUTCOME.rejected && outcome !== OUTCOME.deferred) {
      throw new TypeError(`outcome ${outcome} must not carry reasons`);
    }
    if (outcome === OUTCOME.deferred && reasons.some((reason) => reason.severity === "reject")) {
      throw new TypeError("a deferred outcome must not contain a reject reason");
    }

    const primary =
      outcome === OUTCOME.rejected
        ? reasons.find((reason) => reason.severity === "reject")
        : reasons[0];
    if (primary === undefined) {
      throw new TypeError("a rejected outcome requires at least one reject reason");
    }
    if (gate === null) gate = primary.code;
    else if (gate !== primary.code) {
      throw new TypeError(`gate ${gate} does not match the primary reason ${primary.code}`);
    }
  }

  if (outcome === OUTCOME.approved && gate !== null) {
    throw new TypeError("outcome approved must not carry a gate");
  }
  if ((outcome === OUTCOME.rejected || outcome === OUTCOME.deferred) && gate === null) {
    throw new TypeError(`outcome ${outcome} requires a gate`);
  }
  if (outcome !== OUTCOME.rejected && outcome !== OUTCOME.deferred && gate !== null) {
    throw new TypeError(`outcome ${outcome} must not carry a gate (got ${gate})`);
  }

  const subjectKind = requireText(input.subjectKind, "subjectKind");
  const subjectId = requireText(input.subjectId, "subjectId");
  const subjectName = input.subjectName ?? "";
  if (typeof subjectName !== "string") throw new TypeError("subjectName must be a string");

  const at = input.at == null ? new Date().toISOString() : requireText(input.at, "at");
  const reason = optionalText(input.reason, "reason");
  const runId = input.runId == null ? null : requireText(input.runId, "runId");
  const release = input.release == null ? null : normaliseRelease(input.release);

  const hasComponents = input.components !== undefined && input.components !== null;
  const hasScore = input.score !== undefined && input.score !== null;
  if (hasComponents !== hasScore) {
    throw new TypeError("components and score must both be present or both be null");
  }

  let components: Record<string, number> | null = null;
  let componentsJson: string | null = null;
  let score: number | null = null;
  if (hasComponents) {
    const checked = validateComponents(input.components);
    if (!checked.ok) {
      const detail = checked.errors.map((error) => `${error.path} ${error.message}`).join("; ");
      throw new TypeError(`invalid components: ${detail}`);
    }
    components = { ...(input.components as Record<string, number>) };
    componentsJson = JSON.stringify(components);

    if (typeof input.score !== "number" || !Number.isFinite(input.score)) {
      throw new TypeError("score must be a finite number when components are present");
    }
    score = input.score;
  }

  return {
    at,
    mediaType,
    subjectKind,
    subjectId,
    subjectName,
    action,
    outcome,
    gate,
    reasons,
    reasonsJson: reasons.length === 0 ? null : JSON.stringify(reasons),
    quality,
    qualityJson: quality === null ? null : JSON.stringify(quality),
    components,
    componentsJson,
    score,
    reason,
    runId,
    release,
  };
}
