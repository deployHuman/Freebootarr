/**
 * One discovery run.
 *
 * The order is the contract: gather (bounded per source) → dedupe by the
 * domain's key → ownership → rate and validate → floor → record. The record is
 * written in one batch, so a run cannot half-publish, and a single candidate
 * that cannot be evaluated becomes a row with a gate instead of aborting the
 * other candidates.
 *
 * Gate mapping follows the record's schema exactly:
 * - a validation rejection is `rejected` with its gate;
 * - a dropped duplicate is `deferred` with `superseded`;
 * - a per-source overflow is `deferred` with `source_cap`;
 * - `below_floor` carries no gate and names the score and floor in its text;
 * - `published` carries no gate.
 *
 * `deferred` is the honest reading of "not now": the candidate was fine, the
 * run simply did not choose it. Those reasons have `defer` severity, which the
 * record enforces.
 */

import { randomUUID } from "node:crypto";
import { mediaWantedMaxPerRun } from "../media/index.js";
import { discoveryTaste } from "./recommendations.js";
import type { WantedRegistry } from "./registry.js";
import { effectiveSettings } from "../settings.js";
import { WantedStore } from "./store.js";
import type { DiscoveryRunReport, RunDiscoveryOptions } from "./types.js";
import { requireText } from "../validators.js";
import { applyDedupe, applySourceCap, collectCandidates } from "./engine/collection.js";
import {
  DEFAULT_SOURCE_LIMIT,
  finiteFloor,
  mergedWeights,
  positiveInteger,
  resolveSubjectFilters,
  selectSources,
} from "./engine/options.js";
import { promoteCandidates } from "./engine/promotion.js";
import { emptyRunReport, recordRunDecisions, summarizeRun } from "./engine/reporting.js";
import type { SourceRunState } from "./engine/types.js";

export async function runDiscovery(
  registry: WantedRegistry,
  domainId: string,
  options: RunDiscoveryOptions = {},
): Promise<DiscoveryRunReport> {
  const domain = registry.require(domainId);
  const settings = options.settings ?? effectiveSettings();
  const maxPerRun = mediaWantedMaxPerRun(domain.mediaType, settings);
  const taste = discoveryTaste(settings);
  const limitPerSource = positiveInteger(
    options.limitPerSource,
    "limitPerSource",
    Math.max(1, settings.max_subjects ?? DEFAULT_SOURCE_LIMIT),
  );
  const floor = finiteFloor(options.floor, settings.min_score);
  const weights = mergedWeights(settings.weights, options.weights);
  const now = options.now ?? new Date().toISOString();
  if (Number.isNaN(Date.parse(now))) throw new TypeError(`now is not a valid date: ${now}`);
  const runId = options.runId === undefined ? randomUUID() : requireText(options.runId, "runId");
  const actor = options.actor === undefined ? "core:wanted" : requireText(options.actor, "actor");
  const promote = options.promote === true;
  // The caller may inject a store (tests, a future SQL implementation). With
  // promotion on and no injection, the state-dir file store is the default.
  const store = options.store ?? (promote ? new WantedStore() : undefined);

  const { subjectIds, subjectPrefixes } = resolveSubjectFilters(options);
  const selected = selectSources(domain, options.sources);

  const startedAt = new Date().toISOString();
  const wallStart = Date.now();
  const sources: SourceRunState[] = selected.map((source) => ({
    source: { id: source.id, label: source.label },
    considered: 0,
    durationMs: 0,
    error: null,
  }));

  if (selected.length === 0) {
    const note =
      domain.sources.length === 0 ? "no sources configured" : "no sources were selected for this run";
    return emptyRunReport({ domain, runId, startedAt, wallStart, floor, weights, note });
  }

  if (promote && store !== undefined) {
    const capacity = store.capacity(domain.mediaType, now);
    if (capacity.blockedBy !== null) {
      const side = capacity.blockedBy === "daily" ? capacity.daily : capacity.total;
      return emptyRunReport({
        domain,
        runId,
        startedAt,
        wallStart,
        floor,
        weights,
        note: `wanted ${capacity.blockedBy} cap reached: ${String(side.used)}/${String(side.limit)} used`,
      });
    }
  }

  const policy = domain.createPolicy({
    now,
    lookbackDays: settings.lookback_days,
    taste,
  });

  const { evaluated, errors } = await collectCandidates({
    domain,
    selected,
    sources,
    limitPerSource,
    now,
    taste,
    policy,
    weights,
    floor,
    policyFor: options.policyFor,
    signal: options.signal,
    subjectIds,
    subjectPrefixes,
  });

  applyDedupe(evaluated);
  applySourceCap(evaluated, selected.length, limitPerSource);

  const decisions = recordRunDecisions(evaluated, domain, now, runId, weights, taste);
  const held = promoteCandidates({
    domain,
    evaluated,
    decisions,
    errors,
    runId,
    actor,
    now,
    taste,
    lookbackDays: settings.lookback_days,
    promote,
    store,
    sources,
    musicRecommendationLimit: options.musicRecommendationLimit,
    maxPerRun,
  });

  return summarizeRun({
    domain,
    runId,
    startedAt,
    wallStart,
    floor,
    weights,
    evaluated,
    sources,
    errors,
    held,
  });
}
