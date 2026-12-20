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
} from "../domain.js";
import { CONFIG } from "../config/index.js";
import { selectDecisionPage, selectDecisionRow } from "../persist/decisions.js";
import { requireText } from "../validators.js";
import { enumValue } from "./normalise.js";
import { rowToDecision } from "./persistence.js";
import type { Decision } from "./types.js";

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
