/**
 * Report rows and totals for the wanted acquisition pass.
 */

import { OUTCOME } from "../domain.js";
import {
  ACQUIRE_OUTCOME,
  type WantedAcquireItemReport,
  type WantedAcquireTotals,
} from "./acquire-types.js";
import type { WantedItem } from "./types.js";
import type { CandidateEvaluation } from "./acquire-evaluate-candidates.js";

export function zeroTotals(): WantedAcquireTotals {
  return { processed: 0, grabbed: 0, previewed: 0, noMatch: 0, refused: 0, errors: 0, skipped: 0 };
}

export function summarize(items: readonly WantedAcquireItemReport[]): WantedAcquireTotals {
  let processed = 0;
  let grabbed = 0;
  let previewed = 0;
  let noMatch = 0;
  let refused = 0;
  let errors = 0;
  let skipped = 0;
  for (const item of items) {
    if (item.outcome === ACQUIRE_OUTCOME.grabbed) grabbed += 1;
    else if (item.outcome === ACQUIRE_OUTCOME.preview) previewed += 1;
    else if (item.outcome === ACQUIRE_OUTCOME.noMatch) noMatch += 1;
    else if (item.outcome === ACQUIRE_OUTCOME.refused) refused += 1;
    else if (item.outcome === ACQUIRE_OUTCOME.error) errors += 1;
    else skipped += 1;
    if (item.outcome !== ACQUIRE_OUTCOME.skipped) processed += 1;
  }
  return { processed, grabbed, previewed, noMatch, refused, errors, skipped };
}

export function failedReport(
  wanted: WantedItem,
  outcome: WantedAcquireItemReport["outcome"],
  reason: string,
  extra: Partial<WantedAcquireItemReport> = {},
): WantedAcquireItemReport {
  return {
    wantedId: wanted.id,
    subjectId: wanted.subjectId,
    subjectName: wanted.subjectName,
    mediaType: wanted.mediaType,
    outcome,
    reason,
    considered: 0,
    approved: 0,
    rejected: 0,
    deferred: 0,
    decisionId: null,
    grabId: null,
    release: null,
    selected: null,
    candidates: [],
    ...extra,
  };
}

export function reportFromEvaluation(
  wanted: WantedItem,
  evaluation: CandidateEvaluation,
  outcome: WantedAcquireItemReport["outcome"],
  reason: string | null,
  extra: Partial<WantedAcquireItemReport> = {},
): WantedAcquireItemReport {
  const approved = evaluation.candidates.filter(
    (entry) => entry.validation.outcome === OUTCOME.approved,
  ).length;
  const rejected = evaluation.candidates.filter(
    (entry) => entry.validation.outcome === OUTCOME.rejected,
  ).length;
  const deferred = evaluation.candidates.filter(
    (entry) => entry.validation.outcome === OUTCOME.deferred,
  ).length;
  return {
    wantedId: wanted.id,
    subjectId: wanted.subjectId,
    subjectName: wanted.subjectName,
    mediaType: wanted.mediaType,
    outcome,
    reason,
    considered: evaluation.candidates.length,
    approved,
    rejected,
    deferred,
    decisionId: null,
    grabId: null,
    release: null,
    selected: null,
    candidates: evaluation.previews,
    ...extra,
  };
}
