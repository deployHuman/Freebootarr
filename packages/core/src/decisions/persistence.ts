import {
  isAction,
  isGate,
  isMediaType,
  isOutcome,
} from "../domain.js";
import { appendEvent } from "../events/stream.js";
import { EVENT_TYPE } from "../events/types.js";
import { isRecord, tryParseJson } from "../json.js";
import { loggerFor } from "../logs/root.js";
import {
  inDecisionTransaction,
  type DecisionInsert,
  type DecisionRow,
} from "../persist/decisions.js";
import {
  normalise,
  normaliseQuality,
  normaliseReasons,
  type NormalisedDecision,
} from "./normalise.js";
import type { Decision, DecisionInput, ReleaseIdentity } from "./types.js";

const DECISION_ACTOR = "core:decisions";

function readEnum<T extends string>(
  value: unknown,
  guard: (candidate: unknown) => candidate is T,
  column: string,
): T {
  if (!guard(value)) {
    throw new Error(`decisions.${column} holds an unknown value: ${String(value)}`);
  }
  return value;
}

/** A stored release, or null for a row written before the ledger existed. */
function rowToRelease(row: DecisionRow): ReleaseIdentity | null {
  if (row.release_identity === null && row.release_indexer_id === null) return null;
  const infoHash = row.release_info_hash;
  const guid = row.release_guid;
  return {
    // A row with a ledger key always wrote its indexer; the fallback keeps the
    // reader total rather than throwing on evidence it cannot explain.
    indexerId: row.release_indexer_id ?? "",
    guid,
    infoHash,
    sizeBytes: row.release_size_bytes === null ? null : Number(row.release_size_bytes),
    identityTier: infoHash !== null ? "info-hash" : guid !== null ? "guid" : "none",
    identity: row.release_identity,
  };
}

function readJsonColumn<T>(
  text: string | null,
  read: (value: unknown) => T | null,
): T | null {
  if (text === null) return null;
  const parsed = tryParseJson(text);
  return parsed.ok ? read(parsed.value) : null;
}

export function rowToDecision(row: DecisionRow): Decision {
  return {
    id: Number(row.id),
    at: row.at,
    mediaType: readEnum(row.media_type, isMediaType, "media_type"),
    subjectKind: row.subject_kind,
    subjectId: row.subject_id,
    subjectName: row.subject_name,
    action: readEnum(row.action, isAction, "action"),
    outcome: readEnum(row.outcome, isOutcome, "outcome"),
    gate: row.gate === null ? null : readEnum(row.gate, isGate, "gate"),
    reasons: readJsonColumn(row.reasons_json, (value) => normaliseReasons(value)),
    quality: readJsonColumn(row.quality_json, (value) => normaliseQuality(value)),
    components: readJsonColumn(row.components_json, (value) =>
      isRecord(value) ? (value as Record<string, number>) : null,
    ),
    score: row.score === null ? null : Number(row.score),
    reason: row.reason,
    runId: row.run_id,
    release: rowToRelease(row),
  };
}

/** One row's columns, named the way the store binds them. */
function toDecisionInsert(item: NormalisedDecision): DecisionInsert {
  return {
    at: item.at,
    mediaType: item.mediaType,
    subjectKind: item.subjectKind,
    subjectId: item.subjectId,
    subjectName: item.subjectName,
    action: item.action,
    outcome: item.outcome,
    gate: item.gate,
    reasonsJson: item.reasonsJson,
    qualityJson: item.qualityJson,
    componentsJson: item.componentsJson,
    score: item.score,
    reason: item.reason,
    runId: item.runId,
    releaseIndexerId: item.release?.indexerId ?? null,
    releaseGuid: item.release?.guid ?? null,
    releaseInfoHash: item.release?.infoHash ?? null,
    releaseSizeBytes: item.release?.sizeBytes ?? null,
    releaseIdentity: item.release?.identity ?? null,
  };
}

function insertOne(id: number, item: NormalisedDecision): Decision {
  const decision: Decision = {
    id,
    at: item.at,
    mediaType: item.mediaType,
    subjectKind: item.subjectKind,
    subjectId: item.subjectId,
    subjectName: item.subjectName,
    action: item.action,
    outcome: item.outcome,
    gate: item.gate,
    reasons: item.reasons.length === 0 ? null : item.reasons.map((reason) => ({ ...reason })),
    quality: item.quality === null ? null : { ...item.quality },
    components: item.components === null ? null : { ...item.components },
    score: item.score,
    reason: item.reason,
    runId: item.runId,
    release: item.release === null ? null : { ...item.release },
  };

  appendEvent({
    type: EVENT_TYPE.decisionRecorded,
    actor: DECISION_ACTOR,
    at: item.at,
    mediaType: item.mediaType,
    subjectKind: item.subjectKind,
    subjectId: item.subjectId,
    runId: item.runId,
    payload: {
      decisionId: id,
      subjectName: item.subjectName,
      action: item.action,
      outcome: item.outcome,
      gate: item.gate,
      reasons: item.reasons,
      quality: item.quality,
      score: item.score,
      reason: item.reason,
      components: item.components,
      release: item.release,
    },
  });

  // The `decision.recorded` event above is the audit trail; this line only
  // helps someone reading diagnostics around it, so it stays at debug and
  // carries the id that joins the two.
  loggerFor("decisions").debug("decision recorded", {
    decisionId: id,
    outcome: item.outcome,
    gate: item.gate,
    score: item.score,
  });

  return decision;
}

export function recordDecision(input: DecisionInput): Decision {
  const [decision] = recordDecisions([input]);
  // One input, one row: an empty result means the insert reported success without
  // writing, which is the shape of bug that must not travel as `undefined`.
  if (decision === undefined) throw new Error("recordDecisions wrote no row for a single decision");
  return decision;
}

export function recordDecisions(inputs: DecisionInput[]): Decision[] {
  if (!Array.isArray(inputs)) {
    throw new TypeError("recordDecisions expects an array of decisions");
  }

  // Validate the whole batch before the transaction: a bad item must not leave
  // earlier rows committed.
  const normalised = inputs.map((input) => normalise(input));
  if (normalised.length === 0) return [];

  return inDecisionTransaction((insert) =>
    normalised.map((item) => {
      const id = insert(toDecisionInsert(item));
      return insertOne(id, item);
    }),
  );
}
