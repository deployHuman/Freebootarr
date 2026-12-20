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
import type { Gate } from "../domain.js";
import {
  recordDecisions,
  type DecisionInput,
  type DecisionQuality,
  type DecisionReason,
} from "../decisions.js";
import type { Validation } from "../engine/types.js";
import { appendEvent } from "../events.js";
import { scoreComponents } from "../score.js";
import { effectiveSettings } from "../settings.js";
import { mediaWantedMaxPerRun } from "../media/index.js";
import type { WantedRegistry } from "./registry.js";
import { discoveryTaste, recordMusicRecommendations } from "./recommendations.js";
import { MUSIC_RELEASE_DOMAIN_ID } from "./domains/music.js";
import { WantedStore, wantedId } from "./store.js";
import {
  missingRequirements,
  type DiscoveryRunReport,
  type RunDiscoveryOptions,
  type SubjectIdentity,
  type SubjectPolicyOracle,
  type WantedDomain,
  type WantedItemInput,
  type WantedOutcomeCounts,
  type WantedSourceReport,
} from "./types.js";
import { messageOf } from "../errors.js";
import { requireText } from "../validators.js";

const DEFAULT_SOURCE_LIMIT = 25;
const DECISION_ACTION = "search";

interface SourceRunState {
  readonly source: { id: string; label: string };
  considered: number;
  durationMs: number;
  error: string | null;
}

interface Evaluated {
  readonly sourceIndex: number;
  readonly sourceId: string;
  readonly candidateIndex: number;
  readonly candidate: unknown;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly key: string;
  outcome: "published" | "below_floor" | "rejected" | "deferred";
  gate: Gate | null;
  reasons: DecisionReason[];
  reason: string | null;
  components: Record<string, number> | null;
  score: number | null;
  quality: DecisionQuality | null;
  validation: Validation | null;
  promoted: boolean;
  /** Policy ordering inputs; 0/false when the subject has no policy row. */
  priority: number;
  favourite: boolean;
}

function formatScore(value: number): string {
  return Number(value.toFixed(4)).toString();
}

function positiveInteger(value: unknown, field: string, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new RangeError(`${field} must be a positive integer`);
  }
  return value;
}

function finiteFloor(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new RangeError("floor must be a finite number greater than or equal to zero");
  }
  return value;
}

function mergedWeights(
  defaults: Record<string, number>,
  supplied: Record<string, number> | undefined,
): Record<string, number> {
  const merged: Record<string, number> = { ...defaults };
  if (supplied === undefined) return merged;
  if (typeof supplied !== "object" || supplied === null || Array.isArray(supplied)) {
    throw new TypeError("weights must be an object of numbers");
  }
  for (const [name, value] of Object.entries(supplied)) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw new RangeError(`weights.${name} must be a finite number greater than or equal to zero`);
    }
    merged[name] = value;
  }
  return merged;
}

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
    outcome: "rejected",
    gate: code,
    reasons: [{ code, severity: "reject", message, source }],
    reason: null,
    validation: null,
  };
}

function identifySafely(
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

function deferReason(code: Gate, message: string): DecisionReason {
  return { code, severity: "defer", message, source: "wanted:engine" };
}

function compareCandidates(left: Evaluated, right: Evaluated): number {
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

async function evaluateCandidate(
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
      rejection("identity", `could not key candidate: ${messageOf(error)}`, "wanted:engine", identity),
    );
  }

  let missing: string[];
  try {
    missing = missingRequirements(domain.require, candidate);
  } catch (error) {
    return {
      ...withIdentity(
        rejection(
          "identity",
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
          "name_plausibility",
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
      ...withIdentity(rejection("identity", identityError, "wanted:engine", identity)),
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
            "identity",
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
          ...withIdentity(rejection("blocked_subject", message, "wanted:policy", identity)),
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
            rejection("already_owned", `${name} is already owned`, "wanted:ownership", identity),
          ),
          key,
        };
      }
    } catch (error) {
      return {
        ...withIdentity(
          rejection(
            "identity",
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
        rejection("identity", `could not rate candidate: ${messageOf(error)}`, "wanted:policy", identity),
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
          "identity",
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
    outcome: "published",
    gate: null,
    reasons: [],
    reason: null,
    components,
    score,
    quality,
    validation,
  };

  if (score !== null && score < floor) {
    evaluated.outcome = "below_floor";
    evaluated.gate = null;
    evaluated.reasons = [];
    evaluated.reason = `score ${formatScore(score)} is below the floor ${formatScore(floor)}`;
    return evaluated;
  }

  if (validation.outcome === "rejected") {
    evaluated.outcome = "rejected";
    evaluated.gate = validation.gate ?? validation.reasons[0]?.code ?? "identity";
    evaluated.reasons = validation.reasons.map((reason) => ({ ...reason }));
    return evaluated;
  }

  if (validation.outcome === "deferred") {
    evaluated.outcome = "deferred";
    evaluated.gate = validation.gate ?? validation.reasons[0]?.code ?? "identity";
    evaluated.reasons = validation.reasons.map((reason) => ({ ...reason }));
    return evaluated;
  }

  return evaluated;
}

function decisionInput(entry: Evaluated, domain: WantedDomain<unknown>, now: string, runId: string): DecisionInput {
  return {
    at: now,
    mediaType: domain.mediaType,
    subjectKind: domain.subjectKind,
    subjectId: entry.subjectId,
    subjectName: entry.subjectName,
    action: DECISION_ACTION,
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

  const subjectIds =
    options.subjectIds === undefined
      ? null
      : new Set(
          options.subjectIds.map((id) => {
            if (typeof id !== "string" || id.trim().length === 0) {
              throw new TypeError("subjectIds must contain non-empty strings");
            }
            return id.trim();
          }),
        );
  const subjectPrefixes =
    options.subjectPrefixes === undefined
      ? null
      : options.subjectPrefixes.map((prefix) => {
          if (typeof prefix !== "string" || prefix.length === 0) {
            throw new TypeError("subjectPrefixes must contain non-empty strings");
          }
          return prefix;
        });

  const configured = new Map(domain.sources.map((source) => [source.id, source]));
  let selected = domain.sources;
  if (options.sources !== undefined) {
    const rawSources: unknown = options.sources;
    if (!Array.isArray(rawSources)) throw new TypeError("sources must be an array of source ids");
    selected = options.sources.map((id) => {
      requireText(id, "sources[]");
      const source = configured.get(id);
      if (source === undefined) {
        const known = [...configured.keys()];
        throw new RangeError(
          `source ${id} is not configured for ${domain.id} ` +
            `(configured: ${known.length === 0 ? "none" : known.join(", ")})`,
        );
      }
      return source;
    });
  }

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
    return {
      runId,
      domainId: domain.id,
      mediaType: domain.mediaType,
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - wallStart,
      floor,
      weights,
      ...zeroCounts(),
      byGate: {},
      byReason: {},
      sources: [],
      errors: [],
      held: 0,
      note,
    };
  }

  if (promote && store !== undefined) {
    const capacity = store.capacity(domain.mediaType, now);
    if (capacity.blockedBy !== null) {
      const side = capacity.blockedBy === "daily" ? capacity.daily : capacity.total;
      return {
        runId,
        domainId: domain.id,
        mediaType: domain.mediaType,
        startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - wallStart,
        floor,
        weights,
        ...zeroCounts(),
        byGate: {},
        byReason: {},
        sources: [],
        errors: [],
        held: 0,
        note: `wanted ${capacity.blockedBy} cap reached: ${String(side.used)}/${String(side.limit)} used`,
      };
    }
  }

  const policy = domain.createPolicy({
    now,
    lookbackDays: settings.lookback_days,
    taste,
  });

  const evaluated: Evaluated[] = [];
  const errors: { source: string; message: string }[] = [];

  for (const [sourceIndex, source] of selected.entries()) {
    if (options.signal?.aborted) throw new Error("discovery run aborted");
    const state = sources[sourceIndex] as SourceRunState;
    const sourceStart = Date.now();
    let fetched: readonly unknown[];
    try {
      fetched = await source.fetch({
        limit: limitPerSource,
        now,
        taste,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
      if (!Array.isArray(fetched)) throw new TypeError("source.fetch returned a non-array");
    } catch (error) {
      if (options.signal?.aborted) throw new Error("discovery run aborted");
      const message = messageOf(error);
      state.error = message;
      state.durationMs = Date.now() - sourceStart;
      errors.push({ source: source.id, message });
      continue;
    }

    for (const [candidateIndex, candidate] of fetched.entries()) {
      if (subjectIds !== null || subjectPrefixes !== null) {
        const identified = identifySafely(
          domain,
          candidate,
          source.id,
          candidateIndex,
        ).identity.subjectId;
        const keep =
          (subjectIds === null || subjectIds.has(identified)) &&
          (subjectPrefixes === null ||
            subjectPrefixes.some((prefix) => identified.startsWith(prefix)));
        if (!keep) continue;
      }
      const entry = await evaluateCandidate(
        domain,
        candidate,
        source.id,
        sourceIndex,
        candidateIndex,
        policy,
        weights,
        floor,
        options.policyFor,
      );
      evaluated.push(entry);
      state.considered += 1;
    }
    state.durationMs = Date.now() - sourceStart;
  }

  // Dedupe: one survivor per domain key. A lower-scoring duplicate is not a
  // rejection — it is the same subject, deferred because a better candidate
  // for it exists in this run.
  const byKey = new Map<string, Evaluated[]>();
  for (const entry of evaluated) {
    if (entry.outcome !== "published") continue;
    const group = byKey.get(entry.key);
    if (group === undefined) byKey.set(entry.key, [entry]);
    else group.push(entry);
  }
  for (const group of byKey.values()) {
    if (group.length < 2) continue;
    const ranked = [...group].sort(compareCandidates);
    const winner = ranked[0] as Evaluated;
    for (const loser of ranked.slice(1)) {
      const winnerName = winner.subjectName.length > 0 ? winner.subjectName : winner.subjectId;
      const winnerScore = winner.score === null ? "" : ` (score ${formatScore(winner.score)})`;
      loser.outcome = "deferred";
      loser.gate = "superseded";
      loser.reasons = [deferReason("superseded", `superseded by ${winnerName}${winnerScore}`)];
      loser.reason = null;
    }
  }

  // Per-source cap: rank the survivors, keep the best, defer the rest. Sorting
  // by score then key makes the cut deterministic with or without ties.
  for (const sourceIndex of selected.keys()) {
    const survivors = evaluated
      .filter((entry) => entry.sourceIndex === sourceIndex && entry.outcome === "published")
      .sort(compareCandidates);
    const dropped = survivors.slice(limitPerSource);
    for (const entry of dropped) {
      entry.outcome = "deferred";
      entry.gate = "source_cap";
      entry.reasons = [
        deferReason(
          "source_cap",
          `source cap of ${limitPerSource} reached; ${entry.score === null ? "unscored" : formatScore(entry.score)} ranked below the ${Math.min(limitPerSource, survivors.length)} kept candidate(s)`,
        ),
      ];
      entry.reason = null;
    }
  }

  // One batch: validation happens before the first INSERT, so a bad row cannot
  // leave earlier outcomes committed.
  const decisions = recordDecisions(evaluated.map((entry) => {
    const input = decisionInput(entry, domain, now, runId);
    if (entry.outcome !== "published" || domain.explain === undefined || entry.components === null) return input;
    const contributions = Object.fromEntries(
      Object.entries(entry.components).map(([key, value]) => [key, value * (weights[key] ?? 0)]),
    );
    return { ...input, reason: domain.explain(entry.candidate, taste, contributions) };
  }));
  const recommendationLimit = domain.id === MUSIC_RELEASE_DOMAIN_ID ? options.musicRecommendationLimit : undefined;
  const retainRecommendations =
    recommendationLimit !== undefined && sources.some((source) => source.error === null);

  let held = 0;
  if ((promote && store !== undefined) || retainRecommendations) {
    // Decide every promotion first, then write one batch. `add` rewrites the
    // whole wanted document, so a run that promoted a hundred subjects wrote
    // and re-serialised a growing list a hundred times; `addMany` validates the
    // whole set before the first byte and commits once.
    const promotions: { entry: Evaluated; input: WantedItemInput; decisionId: number }[] = [];
    for (const [index, entry] of evaluated.entries()) {
      if (entry.outcome !== "published" || entry.validation === null) continue;
      let promoteThis = false;
      try {
        promoteThis = domain.promoteWhen(entry.candidate, entry.validation);
      } catch (error) {
        errors.push({
          source: "promotion",
          message: `could not decide promotion for ${entry.subjectId}: ${messageOf(error)}`,
        });
        continue;
      }
      if (!promoteThis) continue;
      const decision = decisions[index];
      if (decision === undefined) throw new Error("Eligible discovery candidate has no recorded decision");
      promotions.push({
        entry,
        decisionId: decision.id,
        input: {
          domainId: domain.id,
          mediaType: domain.mediaType,
          subjectKind: domain.subjectKind,
          subjectId: entry.subjectId,
          subjectName: entry.subjectName,
          state: "wanted",
          reason: domain.explain === undefined ? `promoted by discovery run ${runId}`
            : decision.reason ?? "Added by a discovery run.",
          runId,
          origin: "discovery",
          at: now,
        },
      });
    }
    promotions.sort((left, right) => compareCandidates(left.entry, right.entry));
    if (promote && store !== undefined && promotions.length > 0) {
      // The per-run cap counts only items that would be newly added: existing
      // wanted/ignored/imported rows at the top of the ranking must not consume
      // the run's allowance and starve candidates below them.
      const fresh = promotions.filter(
        (promotion) => store.get(wantedId(domain.id, promotion.entry.subjectId)) === null,
      );
      const selected = maxPerRun > 0 ? fresh.slice(0, maxPerRun) : fresh;
      const runHeld = fresh.length - selected.length;
      if (selected.length > 0) {
        try {
          const result = store.addMany(selected.map((promotion) => promotion.input), actor);
          const created = new Set(result.createdIds);
          for (const promotion of selected) {
            if (created.has(wantedId(domain.id, promotion.entry.subjectId))) {
              promotion.entry.promoted = true;
            }
          }
          const refused = result.refused.length;
          held = refused + runHeld;
          if (held > 0) {
            const byCap: { daily: number; total: number; run?: number } = { daily: 0, total: 0 };
            if (runHeld > 0) byCap.run = runHeld;
            for (const refusal of result.refused) byCap[refusal.reason] += 1;
            appendEvent({
              type: "wanted.cap.held",
              actor,
              at: now,
              mediaType: domain.mediaType,
              runId,
              payload: {
                domainId: domain.id,
                held,
                byCap,
              },
            });
          }
        } catch (error) {
          // The batch is atomic on validation, so a refused set named every
          // subject it would have promoted rather than a half-applied prefix.
          errors.push({
            source: "promotion",
            message: `could not promote ${selected.length} subject(s): ${messageOf(error)}`,
          });
        }
      }
    }
    if (retainRecommendations) {
      const eligible = promotions.slice(0, recommendationLimit);
      recordMusicRecommendations(runId, actor, eligible.map((entry) => entry.decisionId), taste, settings.lookback_days);
    }
  }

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
    if (entry.outcome === "published") totals.published += 1;
    else if (entry.outcome === "below_floor") totals.belowFloor += 1;
    else if (entry.outcome === "rejected") totals.rejected += 1;
    else totals.deferred += 1;
    if (entry.promoted) totals.promoted += 1;
    addGate(byGate, entry.gate);
    addReasons(byReason, entry.reasons);

    const bucket = perSource.get(entry.sourceId);
    if (bucket !== undefined) {
      bucket.counts.considered += 1;
      if (entry.outcome === "published") bucket.counts.published += 1;
      else if (entry.outcome === "below_floor") bucket.counts.belowFloor += 1;
      else if (entry.outcome === "rejected") bucket.counts.rejected += 1;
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
