/**
 * Decision records: every candidate the engine considered, including the ones
 * it rejected.
 *
 * Components are stored **pre-weight** (`{"chart":0,"relevance":0.62,...}`) so
 * `Σ wᵢ·cᵢ` over the stored values reproduces the stored score exactly. That is
 * what makes re-scoring with new weights a client-side computation instead of a
 * re-run. Rejections are first-class rows: a rejected decision must carry a
 * gate, which is what makes "why wasn't this grabbed?" answerable in SQL.
 *
 * Writes are atomic: `recordDecisions` validates every item before the first
 * INSERT, so one bad item cannot leave rows behind without their
 * `decision.recorded` events.
 *
 * A decision may also carry the **release it judged** — `indexerId`, `guid`,
 * `infoHash` and size — and a derived `release_identity` key. That key is the
 * acquisition ledger: without it the same release comes back on the next RSS
 * pass after it failed or was imported, which is exactly the re-grab loop the
 * surveyed applications report (Sonarr #8663, #9320, #9283; Lidarr #4342).
 * `releaseIdentity` is the only place the key is built, and it reuses the
 * shared hash normaliser rather than a second copy of the rule that fixed the
 * lowercase-hash re-grab (Lidarr #6187, `search/identity.ts`).
 */

import {
  MEDIA_TYPES,
  ACTIONS,
  OUTCOMES,
  GATES,
  isAction,
  isGate,
  isMediaType,
  isOutcome,
  type Action,
  type Gate,
  type MediaType,
  type Outcome,
} from "./domain.js";
import { CONFIG } from "./config/index.js";
import {
  countGrabAttempts,
  inDecisionTransaction,
  selectDecisionPage,
  selectDecisionRow,
  selectLatestGrabAttemptOutcome,
  selectLiveGrabForRelease,
  selectNewestDecisionId,
  type DecisionInsert,
  type DecisionRow,
} from "./persist/decisions.js";
import { normaliseInfoHash } from "./search/identity.js";
import { searchResultRef } from "./search/ref.js";
// Re-exported so existing callers keep one import path; the implementation is
// pure and lives beside its second caller.
export { scoreComponents } from "./score.js";
import { appendEvent } from "./events.js";
import { loggerFor } from "./logs/root.js";
import { isRecord } from "./json.js";
import { optionalText, requireText } from "./validators.js";
import { MS_PER_DAY } from "./time.js";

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

const DECISION_ACTOR = "core:decisions";

interface NormalisedDecision {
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

function enumValue<T extends string>(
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

function normaliseReasons(value: unknown): DecisionReason[] {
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

function normaliseQuality(value: unknown): DecisionQuality | null {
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

/**
 * Validate and normalise the release a decision judged.
 *
 * The hash goes through `normaliseInfoHash` — the shared rule that lowercases
 * and rejects a wrong length — so this module never grows a second copy of the
 * case handling that stopped the lowercase-hash re-grab. A hash that normalises
 * to nothing is treated as absent, which pushes the key to the guid tier and,
 * if that is absent too, leaves identity unknown.
 */
export function normaliseRelease(release: ReleaseIdentityInput): ReleaseIdentity {
  if (!isRecord(release)) throw new TypeError("release must be an object");

  const indexerId = requireText(release.indexerId, "release.indexerId");

  let guid: string | null = null;
  if (release.guid !== undefined && release.guid !== null) {
    if (typeof release.guid !== "string") throw new TypeError("release.guid must be a string");
    // An empty guid is a missing guid, not a guid of "".
    guid = release.guid.length === 0 ? null : release.guid;
  }

  let infoHash: string | null = null;
  if (release.infoHash !== undefined && release.infoHash !== null) {
    if (typeof release.infoHash !== "string") {
      throw new TypeError("release.infoHash must be a string");
    }
    infoHash = normaliseInfoHash(release.infoHash);
  }

  let sizeBytes: number | null = null;
  if (release.sizeBytes !== undefined && release.sizeBytes !== null) {
    if (!Number.isSafeInteger(release.sizeBytes) || release.sizeBytes < 0) {
      throw new TypeError("release.sizeBytes must be a non-negative safe integer");
    }
    sizeBytes = release.sizeBytes;
  }

  const identityTier: ReleaseIdentityTier =
    infoHash !== null ? "info-hash" : guid !== null ? "guid" : "none";

  return {
    indexerId,
    guid,
    infoHash,
    sizeBytes,
    identityTier,
    // A guid never crosses indexers, so it is always prefixed with the indexer
    // that issued it; a hash is the swarm and is already global.
    identity: infoHash ?? (guid === null ? null : `${indexerId}:${guid}`),
  };
}

/** The ledger key for a release, or null when it carries no usable identity. */
export function releaseIdentity(release: ReleaseIdentityInput): string | null {
  return normaliseRelease(release).identity;
}

function normalise(input: DecisionInput): NormalisedDecision {
  if (!isRecord(input)) throw new TypeError("a decision must be an object");

  const mediaType = enumValue(input.mediaType, isMediaType, "mediaType", MEDIA_TYPES);
  const action = enumValue(input.action, isAction, "action", ACTIONS);
  const outcome = enumValue(input.outcome, isOutcome, "outcome", OUTCOMES);
  let gate = input.gate == null ? null : enumValue(input.gate, isGate, "gate", GATES);
  const reasons = normaliseReasons(input.reasons);
  const quality = normaliseQuality(input.quality);

  if (reasons.length > 0) {
    if (outcome !== "rejected" && outcome !== "deferred") {
      throw new TypeError(`outcome ${outcome} must not carry reasons`);
    }
    if (outcome === "deferred" && reasons.some((reason) => reason.severity === "reject")) {
      throw new TypeError("a deferred outcome must not contain a reject reason");
    }

    const primary =
      outcome === "rejected"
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

  if (outcome === "approved" && gate !== null) {
    throw new TypeError("outcome approved must not carry a gate");
  }
  if ((outcome === "rejected" || outcome === "deferred") && gate === null) {
    throw new TypeError(`outcome ${outcome} requires a gate`);
  }
  if (outcome !== "rejected" && outcome !== "deferred" && gate !== null) {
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

function rowToDecision(row: DecisionRow): Decision {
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
    reasons:
      row.reasons_json === null
        ? null
        : normaliseReasons(JSON.parse(row.reasons_json) as unknown),
    quality:
      row.quality_json === null
        ? null
        : normaliseQuality(JSON.parse(row.quality_json) as unknown),
    components:
      row.components_json === null
        ? null
        : (JSON.parse(row.components_json) as Record<string, number>),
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
    type: "decision.recorded",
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

export function getDecision(id: number): Decision | null {
  if (!Number.isInteger(id) || id <= 0) {
    throw new TypeError("id must be a positive integer");
  }
  const row = selectDecisionRow(id);
  return row === undefined ? null : rowToDecision(row);
}

export function queryDecisions(
  query: {
    mediaType?: MediaType | undefined;
    subjectKind?: string | undefined;
    subjectId?: string | undefined;
    action?: Action | undefined;
    outcome?: Outcome | undefined;
    gate?: Gate | undefined;
    reasonCode?: Gate | undefined;
    runId?: string | undefined;
    /** Only decisions for this ledger key; a release with no identity never matches. */
    releaseIdentity?: string | undefined;
    since?: string | undefined;
    until?: string | undefined;
    limit?: number | undefined;
    offset?: number | undefined;
  } = {},
): Decision[] {
  const where: string[] = [];
  const params: (string | number)[] = [];

  if (query.mediaType !== undefined) {
    where.push("media_type = ?");
    params.push(enumValue(query.mediaType, isMediaType, "mediaType", MEDIA_TYPES));
  }
  if (query.subjectKind !== undefined) {
    where.push("subject_kind = ?");
    params.push(requireText(query.subjectKind, "subjectKind"));
  }
  if (query.subjectId !== undefined) {
    where.push("subject_id = ?");
    params.push(requireText(query.subjectId, "subjectId"));
  }
  if (query.action !== undefined) {
    where.push("action = ?");
    params.push(enumValue(query.action, isAction, "action", ACTIONS));
  }
  if (query.outcome !== undefined) {
    where.push("outcome = ?");
    params.push(enumValue(query.outcome, isOutcome, "outcome", OUTCOMES));
  }
  if (query.gate !== undefined) {
    where.push("gate = ?");
    params.push(enumValue(query.gate, isGate, "gate", GATES));
  }
  if (query.reasonCode !== undefined) {
    where.push(
      "EXISTS (SELECT 1 FROM json_each(decisions.reasons_json) " +
        "WHERE json_extract(value, '$.code') = ?)",
    );
    params.push(enumValue(query.reasonCode, isGate, "reasonCode", GATES));
  }
  if (query.runId !== undefined) {
    where.push("run_id = ?");
    params.push(requireText(query.runId, "runId"));
  }
  if (query.releaseIdentity !== undefined) {
    where.push("release_identity = ?");
    params.push(requireText(query.releaseIdentity, "releaseIdentity"));
  }
  if (query.since !== undefined) {
    where.push("at_ms >= epoch_ms(?)");
    params.push(requireText(query.since, "since"));
  }
  if (query.until !== undefined) {
    where.push("at_ms <= epoch_ms(?)");
    params.push(requireText(query.until, "until"));
  }

  let limit = CONFIG.list.defaultLimit.default;
  if (query.limit !== undefined) {
    if (typeof query.limit !== "number" || !Number.isFinite(query.limit)) {
      throw new TypeError("limit must be a finite number");
    }
    limit = Math.min(Math.max(Math.trunc(query.limit), 1), CONFIG.list.maxLimit.default);
  }

  let offset = 0;
  if (query.offset !== undefined) {
    if (typeof query.offset !== "number" || !Number.isFinite(query.offset)) {
      throw new TypeError("offset must be a finite number");
    }
    offset = Math.max(Math.trunc(query.offset), 0);
  }

  const rows = selectDecisionPage({ where, params, limit, offset });
  return rows.map(rowToDecision);
}

/**
 * What the acquisition ledger knows about one release.
 *
 * `allowed` is the only verdict that lets a candidate through; a refusal always
 * names the evidence that produced it, because the rule is that a rejection is
 * recorded rather than silently dropped.
 */
export type ReleaseLedgerStatus =
  | "allowed"
  | "already_grabbed"
  | "already_imported"
  | "attempts_exhausted";

export type ReleaseSkipReason = Exclude<ReleaseLedgerStatus, "allowed">;

export interface ReleaseLedgerVerdict {
  readonly release: ReleaseIdentity;
  readonly status: ReleaseLedgerStatus;
  /** Null when allowed; otherwise the code a recorded reason carries. */
  readonly reasonCode: ReleaseSkipReason | null;
  /** The decision that is the evidence for the verdict, when there is one. */
  readonly decisionId: number | null;
  /** Failed attempts recorded for this release; compared with `attemptBound`. */
  readonly attempts: number;
  readonly attemptBound: number;
}

export interface ReleaseLedgerOptions {
  /**
   * The configured attempt ceiling (`settings.downloads.attempts`). Required:
   * defaults belong to `config/`, and this module must not invent one.
   */
  readonly attemptBound: number;
}

/**
 * The latest recorded transition of any grab that was approved by a decision
 * carrying this identity. Null when the identity has no grab yet.
 */
function latestAttemptOutcome(identity: string): string | null {
  return (
    selectLatestGrabAttemptOutcome({
      where: ["decisions.release_identity = ?"],
      params: [identity],
    }) ?? null
  );
}

/**
 * Failed send attempts recorded for the identity.
 *
 * One failed grab writes one `failed` transition (the client failover that
 * preceded it is a run of `queued` rows), so this counts failed sends, not
 * client probes. That is the counter the attempt bound is applied to.
 * `vanished` and `cleaned` are deliberately not counted: they mean the client
 * forgot the job or removed it, which is not proof the release failed, and
 * re-sending a reportedly-missing job could duplicate a download.
 */
function failedAttempts(identity: string): number {
  return countGrabAttempts({
    where: ["decisions.release_identity = ?", "grab_attempts.outcome = 'failed'"],
    params: [identity],
  });
}

/**
 * The decision that approved or grabbed this identity, newest first.
 *
 * A discovery decision does not count: an RSS pass records every candidate it
 * scores with action `search` and outcome `published` on each run without
 * grabbing anything, and the wanted store already dedupes that promotion. The
 * ledger blocks the actions that *send*: a decision recorded with action
 * `grab`, or one that ended `approved`.
 *
 * A rejected or deferred grab decision is not evidence either — the RSS skip
 * itself is one — otherwise a refusal would re-approve itself on the next pass
 * instead of leaving the original approval as the answer.
 */
function approvalEvidence(identity: string): number | null {
  return (
    selectNewestDecisionId({
      where: [
        "decisions.release_identity = ?",
        "(decisions.outcome = 'approved'" +
          " OR (decisions.action = 'grab'" +
          " AND decisions.outcome IN ('published','approved')))",
      ],
      params: [identity],
    }) ?? null
  );
}

/**
 * The decision behind a committed import of this identity.
 *
 * Two evidences are accepted because the pipeline writes them at different
 * moments and either one is proof the bytes arrived: a library row placed under
 * the decision, or a grab whose import row reached `committed`.
 */
function importEvidence(identity: string): number | null {
  return (
    selectNewestDecisionId({
      where: [
        "decisions.release_identity = ?",
        "(EXISTS (SELECT 1 FROM library_entries l" +
          " WHERE l.decision_id = decisions.id)" +
          " OR EXISTS (SELECT 1 FROM grabs g" +
          " JOIN imports i ON i.grab_id = g.id" +
          " WHERE g.decision_id = decisions.id AND i.state = 'committed'))",
      ],
      params: [identity],
    }) ?? null
  );
}

/**
 * Ask the ledger whether a release may be grabbed again.
 *
 * The answer, in order:
 *
 * 1. **Imported** — a library row or a committed import for the identity. Never
 *    grabbed again; the bytes are already there.
 * 2. **No approval** — nothing approved or grabbed this identity, so it is new.
 *    (A `published` discovery decision is not an approval; see
 *    `approvalEvidence`.)
 * 3. **Approved, last attempt failed** — retry while the number of failed
 *    attempts is below the configured bound, then `attempts_exhausted`. A
 *    failure that has not reached the bound is deliberately not a block: a
 *    tracker hiccup must not cost a release forever, which is why Sonarr's
 *    unbounded re-grab loop and a permanent block are both wrong. Only an
 *    explicit `failed` transition is retryable; a vanished or cleaned job is
 *    not proof the release was bad.
 * 4. **Approved, anything else** — `already_grabbed`. A grab that is queued,
 *    downloading, stalled or finished is in flight or waiting on import; a
 *    second RSS pass must not start it again.
 *
 * Backward compatibility, twice over. A release with neither a hash nor a guid
 * has **unknown** identity and is allowed: a null key is not a match, because
 * every guid-less release from one indexer would otherwise collapse into one
 * key and the first of them would block the rest. A decision row written before
 * `release_identity` existed is the same unknown — its column is NULL, and
 * `release_identity = ?` never matches NULL in SQL — so an old row can never
 * be mistaken for evidence about a new release.
 */
export function releaseLedgerVerdict(
  release: ReleaseIdentityInput,
  options: ReleaseLedgerOptions,
): ReleaseLedgerVerdict {
  const bound = options?.attemptBound;
  if (!Number.isSafeInteger(bound) || bound < 1) {
    throw new TypeError("attemptBound must be a positive integer");
  }

  const record = normaliseRelease(release);
  const verdict = (
    status: ReleaseLedgerStatus,
    extra: { decisionId?: number | null; attempts?: number } = {},
  ): ReleaseLedgerVerdict => ({
    release: record,
    status,
    reasonCode: status === "allowed" ? null : status,
    decisionId: extra.decisionId ?? null,
    attempts: extra.attempts ?? 0,
    attemptBound: bound,
  });

  if (record.identity === null) return verdict("allowed");

  const imported = importEvidence(record.identity);
  if (imported !== null) return verdict("already_imported", { decisionId: imported });

  const approved = approvalEvidence(record.identity);
  const reference =
    record.guid !== null && record.guid.length > 0
      ? searchResultRef(record.indexerId, record.guid)
      : null;
  // A live grab row for the candidate reference is proof of a download even
  // when no decision approved it (an older manual grab) or when a later retry
  // failed on the duplicate the client already held.
  if (reference !== null && selectLiveGrabForRelease(reference) !== undefined) {
    return verdict("already_grabbed", { decisionId: approved ?? null, attempts: 0 });
  }
  if (approved === null) return verdict("allowed");

  const latest = latestAttemptOutcome(record.identity);
  const attempts = failedAttempts(record.identity);
  if (latest === "failed") {
    if (attempts >= bound) {
      return verdict("attempts_exhausted", { decisionId: approved, attempts });
    }
    return verdict("allowed", { decisionId: approved, attempts });
  }
  return verdict("already_grabbed", { decisionId: approved, attempts });
}

export function validateComponents(
  components: unknown,
): { ok: true } | { ok: false; errors: { path: string; message: string }[] } {
  if (!isRecord(components)) {
    return { ok: false, errors: [{ path: "components", message: "must be a plain object" }] };
  }
  const names = Object.keys(components);
  if (names.length === 0) {
    return { ok: false, errors: [{ path: "components", message: "must not be empty" }] };
  }

  const errors: { path: string; message: string }[] = [];
  for (const name of names) {
    const value = components[name];
    const path = `components.${name}`;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      errors.push({ path, message: "must be a finite number" });
    } else if (value < 0 || value > 1) {
      errors.push({ path, message: "must be between 0 and 1" });
    }
  }
  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}

function parseTime(value: unknown, field: string): number {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${field} must be a non-empty date string`);
  }
  const time = Date.parse(value);
  if (Number.isNaN(time)) throw new TypeError(`${field} is not a valid date: ${value}`);
  return time;
}

export function recencyComponent(
  releasedAt: string,
  today: string | Date,
  lookbackDays: number,
): number {
  const released = parseTime(releasedAt, "releasedAt");
  const now = today instanceof Date ? today.getTime() : parseTime(today, "today");
  if (!Number.isFinite(now)) throw new TypeError("today is not a valid date");
  if (typeof lookbackDays !== "number" || !Number.isFinite(lookbackDays) || lookbackDays <= 0) {
    throw new RangeError("lookbackDays must be a positive number");
  }

  const value = 1 - (now - released) / (2 * lookbackDays * MS_PER_DAY);
  return Math.min(1, Math.max(0.5, value));
}
