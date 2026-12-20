/**
 * Run reporting: decision rows and the aggregate report.
 *
 * The record is written in one batch, so a run cannot half-publish. The report
 * is counted from the same evaluated rows after promotion, so its totals match
 * the decisions that were recorded.
 */

import { ACTION, OUTCOME, type Gate } from "../../domain.js";
import {
  recordDecisions,
  type Decision,
  type DecisionInput,
  type DecisionReason,
} from "../../decisions.js";
import type {
  DiscoveryRunReport,
  DiscoveryTaste,
  WantedDomain,
  WantedOutcomeCounts,
  WantedRunError,
  WantedSourceReport,
} from "../types.js";
import type { Evaluated, SourceRunState } from "./types.js";

function zeroCounts(): WantedOutcomeCounts {
  return {
    considered: 0,
    published: 0,
    belowFloor: 0,
    rejected: 0,
    deferred: 0,
    promoted: 0,
  };
}

function addGate(byGate: Record<string, number>, gate: Gate | null): void {
  if (gate === null) return;
  byGate[gate] = (byGate[gate] ?? 0) + 1;
}

function addReasons(byReason: Record<string, number>, reasons: readonly DecisionReason[]): void {
  for (const reason of reasons) {
    byReason[reason.code] = (byReason[reason.code] ?? 0) + 1;
  }
}

function decisionInput(entry: Evaluated, domain: WantedDomain<unknown>, now: string, runId: string): DecisionInput {
  return {
    at: now,
    mediaType: domain.mediaType,
    subjectKind: domain.subjectKind,
    subjectId: entry.subjectId,
    subjectName: entry.subjectName,
    action: ACTION.search,
    outcome: entry.outcome,
    gate: entry.gate,
    reasons: entry.reasons.length === 0 ? null : entry.reasons,
    quality: entry.quality,
    components: entry.components,
    score: entry.score,
    reason: entry.reason,
    runId,
  };
}

export function recordRunDecisions(
  evaluated: readonly Evaluated[],
  domain: WantedDomain<unknown>,
  now: string,
  runId: string,
  weights: Record<string, number>,
  taste: DiscoveryTaste,
): Decision[] {
  // One batch: validation happens before the first INSERT, so a bad row cannot
  // leave earlier outcomes committed.
  return recordDecisions(evaluated.map((entry) => {
    const input = decisionInput(entry, domain, now, runId);
    if (entry.outcome !== OUTCOME.published || domain.explain === undefined || entry.components === null) return input;
    const contributions = Object.fromEntries(
      Object.entries(entry.components).map(([key, value]) => [key, value * (weights[key] ?? 0)]),
    );
    return { ...input, reason: domain.explain(entry.candidate, taste, contributions) };
  }));
}

export interface EmptyRunReportInput {
  readonly domain: WantedDomain<unknown>;
  readonly runId: string;
  readonly startedAt: string;
  readonly wallStart: number;
  readonly floor: number;
  readonly weights: Record<string, number>;
  readonly note: string;
}

export function emptyRunReport(input: EmptyRunReportInput): DiscoveryRunReport {
  return {
    runId: input.runId,
    domainId: input.domain.id,
    mediaType: input.domain.mediaType,
    startedAt: input.startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - input.wallStart,
    floor: input.floor,
    weights: input.weights,
    ...zeroCounts(),
    byGate: {},
    byReason: {},
    sources: [],
    errors: [],
    held: 0,
    note: input.note,
  };
}

export interface RunSummaryInput {
  readonly domain: WantedDomain<unknown>;
  readonly runId: string;
  readonly startedAt: string;
  readonly wallStart: number;
  readonly floor: number;
  readonly weights: Record<string, number>;
  readonly evaluated: readonly Evaluated[];
  readonly sources: readonly SourceRunState[];
  readonly errors: readonly WantedRunError[];
  readonly held: number;
}

export function summarizeRun(input: RunSummaryInput): DiscoveryRunReport {
  const { domain, runId, startedAt, wallStart, floor, weights, evaluated, sources, errors, held } = input;
  const totals = zeroCounts();
  const byGate: Record<string, number> = {};
  const byReason: Record<string, number> = {};
  const perSource = new Map<string, { counts: WantedOutcomeCounts; byGate: Record<string, number>; byReason: Record<string, number> }>();
  for (const state of sources) {
    perSource.set(state.source.id, {
      counts: zeroCounts(),
      byGate: {},
      byReason: {},
    });
  }

  for (const entry of evaluated) {
    totals.considered += 1;
    if (entry.outcome === OUTCOME.published) totals.published += 1;
    else if (entry.outcome === OUTCOME.below_floor) totals.belowFloor += 1;
    else if (entry.outcome === OUTCOME.rejected) totals.rejected += 1;
    else totals.deferred += 1;
    if (entry.promoted) totals.promoted += 1;
    addGate(byGate, entry.gate);
    addReasons(byReason, entry.reasons);

    const bucket = perSource.get(entry.sourceId);
    if (bucket !== undefined) {
      bucket.counts.considered += 1;
      if (entry.outcome === OUTCOME.published) bucket.counts.published += 1;
      else if (entry.outcome === OUTCOME.below_floor) bucket.counts.belowFloor += 1;
      else if (entry.outcome === OUTCOME.rejected) bucket.counts.rejected += 1;
      else bucket.counts.deferred += 1;
      if (entry.promoted) bucket.counts.promoted += 1;
      addGate(bucket.byGate, entry.gate);
      addReasons(bucket.byReason, entry.reasons);
    }
  }

  const sourceReports: WantedSourceReport[] = sources.map((state) => {
    const bucket = perSource.get(state.source.id);
    const counts = bucket?.counts ?? zeroCounts();
    return {
      id: state.source.id,
      label: state.source.label,
      runId,
      ...counts,
      byGate: bucket?.byGate ?? {},
      byReason: bucket?.byReason ?? {},
      durationMs: state.durationMs,
      error: state.error,
    };
  });

  return {
    runId,
    domainId: domain.id,
    mediaType: domain.mediaType,
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - wallStart,
    floor,
    weights,
    ...totals,
    byGate,
    byReason,
    sources: sourceReports,
    errors,
    held,
    note: null,
  };
}
