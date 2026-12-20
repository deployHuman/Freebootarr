/**
 * Promotion: turn approved survivors into wanted items and retain music
 * recommendations.
 *
 * Every promotion is decided first, then written as one batch. `add` rewrites
 * the whole wanted document, so a run that promoted a hundred subjects wrote
 * and re-serialised a growing list a hundred times; `addMany` validates the
 * whole set before the first byte and commits once.
 */

import type { Decision } from "../../decisions.js";
import { OUTCOME } from "../../domain.js";
import { messageOf } from "../../errors.js";
import { MUSIC_RELEASE_DOMAIN_ID } from "../domains/music.js";
import { recordMusicRecommendations } from "../recommendations.js";
import { wantedId, type WantedStore } from "../store.js";
import { WANTED_STATE } from "../types.js";
import type {
  DiscoveryTaste,
  WantedDomain,
  WantedItemInput,
  WantedRunError,
} from "../types.js";
import { compareCandidates } from "./evaluation.js";
import { recordHeldCap } from "./status-events.js";
import type { Evaluated, SourceRunState } from "./types.js";

export interface PromoteCandidatesInput {
  readonly domain: WantedDomain<unknown>;
  readonly evaluated: readonly Evaluated[];
  readonly decisions: readonly Decision[];
  readonly errors: WantedRunError[];
  readonly runId: string;
  readonly actor: string;
  readonly now: string;
  readonly taste: DiscoveryTaste;
  readonly lookbackDays: number;
  readonly promote: boolean;
  readonly store?: WantedStore | undefined;
  readonly sources: readonly SourceRunState[];
  readonly musicRecommendationLimit?: number | undefined;
  readonly maxPerRun: number;
}

export function promoteCandidates(input: PromoteCandidatesInput): number {
  const {
    domain,
    evaluated,
    decisions,
    errors,
    runId,
    actor,
    now,
    taste,
    lookbackDays,
    promote,
    store,
    sources,
    musicRecommendationLimit,
    maxPerRun,
  } = input;
  const recommendationLimit = domain.id === MUSIC_RELEASE_DOMAIN_ID ? musicRecommendationLimit : undefined;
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
      if (entry.outcome !== OUTCOME.published || entry.validation === null) continue;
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
          state: WANTED_STATE.wanted,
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
            recordHeldCap({
              actor,
              at: now,
              mediaType: domain.mediaType,
              runId,
              domainId: domain.id,
              held,
              byCap,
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
      recordMusicRecommendations(runId, actor, eligible.map((entry) => entry.decisionId), taste, lookbackDays);
    }
  }
  return held;
}
