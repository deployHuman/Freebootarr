/**
 * Candidate gathering, dedupe and the per-source cap.
 *
 * Dedupe and the source cap defer rather than reject: the candidate itself was
 * valid, the run simply did not choose it.
 */

import { GATE, OUTCOME } from "../../domain.js";
import { messageOf } from "../../errors.js";
import type {
  CandidateSource,
  DiscoveryTaste,
  SubjectPolicyOracle,
  WantedDomain,
  WantedRunError,
} from "../types.js";
import {
  compareCandidates,
  deferReason,
  evaluateCandidate,
  formatScore,
  identifySafely,
} from "./evaluation.js";
import type { Evaluated, SourceRunState } from "./types.js";

export interface CollectCandidatesInput {
  readonly domain: WantedDomain<unknown>;
  readonly selected: readonly CandidateSource<unknown>[];
  readonly sources: readonly SourceRunState[];
  readonly limitPerSource: number;
  readonly now: string;
  readonly taste: DiscoveryTaste;
  readonly policy: ReturnType<WantedDomain<unknown>["createPolicy"]>;
  readonly weights: Record<string, number>;
  readonly floor: number;
  readonly policyFor?: SubjectPolicyOracle | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly subjectIds: ReadonlySet<string> | null;
  readonly subjectPrefixes: readonly string[] | null;
}

export interface CollectedCandidates {
  readonly evaluated: Evaluated[];
  readonly errors: WantedRunError[];
}

export async function collectCandidates(
  input: CollectCandidatesInput,
): Promise<CollectedCandidates> {
  const {
    domain,
    selected,
    sources,
    limitPerSource,
    now,
    taste,
    policy,
    weights,
    floor,
    policyFor,
    signal,
    subjectIds,
    subjectPrefixes,
  } = input;
  const evaluated: Evaluated[] = [];
  const errors: WantedRunError[] = [];

  for (const [sourceIndex, source] of selected.entries()) {
    if (signal?.aborted) throw new Error("discovery run aborted");
    const state = sources[sourceIndex] as SourceRunState;
    const sourceStart = Date.now();
    let fetched: readonly unknown[];
    try {
      fetched = await source.fetch({
        limit: limitPerSource,
        now,
        taste,
        ...(signal === undefined ? {} : { signal }),
      });
      if (!Array.isArray(fetched)) throw new TypeError("source.fetch returned a non-array");
    } catch (error) {
      if (signal?.aborted) throw new Error("discovery run aborted");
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
        policyFor,
      );
      evaluated.push(entry);
      state.considered += 1;
    }
    state.durationMs = Date.now() - sourceStart;
  }

  return { evaluated, errors };
}

export function applyDedupe(evaluated: Evaluated[]): void {
  // Dedupe: one survivor per domain key. A lower-scoring duplicate is not a
  // rejection — it is the same subject, deferred because a better candidate
  // for it exists in this run.
  const byKey = new Map<string, Evaluated[]>();
  for (const entry of evaluated) {
    if (entry.outcome !== OUTCOME.published) continue;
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
      loser.outcome = OUTCOME.deferred;
      loser.gate = GATE.superseded;
      loser.reasons = [deferReason(GATE.superseded, `superseded by ${winnerName}${winnerScore}`)];
      loser.reason = null;
    }
  }
}

export function applySourceCap(
  evaluated: Evaluated[],
  sourceCount: number,
  limitPerSource: number,
): void {
  // Per-source cap: rank the survivors, keep the best, defer the rest. Sorting
  // by score then key makes the cut deterministic with or without ties.
  for (let sourceIndex = 0; sourceIndex < sourceCount; sourceIndex += 1) {
    const survivors = evaluated
      .filter((entry) => entry.sourceIndex === sourceIndex && entry.outcome === OUTCOME.published)
      .sort(compareCandidates);
    const dropped = survivors.slice(limitPerSource);
    for (const entry of dropped) {
      entry.outcome = OUTCOME.deferred;
      entry.gate = GATE.sourceCap;
      entry.reasons = [
        deferReason(
          GATE.sourceCap,
          `source cap of ${limitPerSource} reached; ${entry.score === null ? "unscored" : formatScore(entry.score)} ranked below the ${Math.min(limitPerSource, survivors.length)} kept candidate(s)`,
        ),
      ];
      entry.reason = null;
    }
  }
}
