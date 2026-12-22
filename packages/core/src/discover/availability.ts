/**
 * A manual availability check for one Discover title.
 *
 * It runs the same query builder, evaluator, tier transport and settings as the
 * wanted-acquire pass, against a transient wanted item that is never stored:
 * no decision, attempt or grab is written. Nothing calls it unless a person
 * presses "Check availability" — there is no sweep over Discover cards.
 */

import { OUTCOME } from "../domain.js";
import type { SearchRequest } from "../indexers/index.js";
import type { Settings } from "../settings/specs.js";
import {
  evaluateCandidates,
  wantedAcquireFallbacksOf,
  wantedAcquireQueryOf,
  wantedAcquireSearchRequestOf,
} from "../wanted/acquire-evaluate.js";
import type {
  WantedAcquireCandidatePreview,
  WantedAcquireSearchResult,
} from "../wanted/acquire-types.js";
import { wantedId } from "../wanted/store.js";
import { WANTED_STATE, type WantedItem, type WantedItemInput } from "../wanted/types.js";

export const DISCOVER_AVAILABILITY_OUTCOMES = [
  "not-released",
  "available",
  "below-quality",
  "none",
] as const;
export type DiscoverAvailabilityOutcome = (typeof DISCOVER_AVAILABILITY_OUTCOMES)[number];

export const DISCOVER_AVAILABILITY_OUTCOME = {
  "not-released": "not-released",
  available: "available",
  "below-quality": "below-quality",
  none: "none",
} as const satisfies Readonly<Record<DiscoverAvailabilityOutcome, DiscoverAvailabilityOutcome>>;

export interface DiscoverAvailabilitySubject {
  readonly season: number | null;
  readonly input: WantedItemInput;
}

export interface DiscoverAvailabilityItem {
  readonly season: number | null;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly outcome: DiscoverAvailabilityOutcome;
  readonly considered: number;
  readonly approved: number;
  readonly rejected: number;
  readonly deferred: number;
  readonly candidates: readonly WantedAcquireCandidatePreview[];
  readonly note: string | null;
}

export interface DiscoverAvailabilityInput {
  readonly items: readonly DiscoverAvailabilitySubject[];
  readonly settings: Settings;
  readonly now: string;
  readonly runId: string;
  readonly search: (request: SearchRequest) => Promise<WantedAcquireSearchResult>;
}

export interface DiscoverAvailabilityResult {
  readonly outcome: DiscoverAvailabilityOutcome;
  readonly items: readonly DiscoverAvailabilityItem[];
}

function transientWanted(input: WantedItemInput, now: string): WantedItem {
  const quality = input.quality;
  return {
    id: wantedId(input.domainId, input.subjectId),
    domainId: input.domainId,
    mediaType: input.mediaType,
    subjectKind: input.subjectKind,
    subjectId: input.subjectId,
    subjectName: input.subjectName,
    state: WANTED_STATE.wanted,
    reason: input.reason ?? null,
    createdAt: input.at ?? now,
    updatedAt: input.at ?? now,
    runId: null,
    origin: "manual",
    ...(quality === undefined ? {} : { quality }),
    ...(input.releaseDate === undefined || input.releaseDate === null
      ? {}
      : { releaseDate: input.releaseDate }),
    ...(input.originalTitle === undefined || input.originalTitle === null
      ? {}
      : { originalTitle: input.originalTitle }),
  };
}

function orderPreviews(
  previews: readonly WantedAcquireCandidatePreview[],
): WantedAcquireCandidatePreview[] {
  const rank = (preview: WantedAcquireCandidatePreview): number =>
    preview.outcome === OUTCOME.approved ? 0 : preview.outcome === OUTCOME.deferred ? 1 : 2;
  return [...previews].sort((left, right) => rank(left) - rank(right));
}

function noteOf(result: WantedAcquireSearchResult): string | null {
  const outcomes = result.outcomes ?? [];
  if (outcomes.length === 0) return null;
  const failed = outcomes.filter((outcome) => outcome.status !== "ok").length;
  if (failed === 0) return null;
  return `${outcomes.length - failed} of ${outcomes.length} sites answered`;
}

function combineOutcomes(
  outcomes: readonly DiscoverAvailabilityOutcome[],
): DiscoverAvailabilityOutcome {
  if (outcomes.includes(DISCOVER_AVAILABILITY_OUTCOME.available)) {
    return DISCOVER_AVAILABILITY_OUTCOME.available;
  }
  if (outcomes.includes(DISCOVER_AVAILABILITY_OUTCOME["below-quality"])) {
    return DISCOVER_AVAILABILITY_OUTCOME["below-quality"];
  }
  return DISCOVER_AVAILABILITY_OUTCOME.none;
}

export async function checkDiscoverAvailability(
  input: DiscoverAvailabilityInput,
): Promise<DiscoverAvailabilityResult> {
  const items: DiscoverAvailabilityItem[] = [];
  for (const subject of input.items) {
    const wanted = transientWanted(subject.input, input.now);
    const query = wantedAcquireQueryOf(wanted);
    if (query === null) {
      items.push({
        season: subject.season,
        subjectId: wanted.subjectId,
        subjectName: wanted.subjectName,
        outcome: DISCOVER_AVAILABILITY_OUTCOME.none,
        considered: 0,
        approved: 0,
        rejected: 0,
        deferred: 0,
        candidates: [],
        note: "The title cannot be turned into a search query.",
      });
      continue;
    }
    let searchResult = await input.search(wantedAcquireSearchRequestOf(query, input.settings));
    let evaluation = evaluateCandidates(
      wanted,
      query,
      searchResult.candidates,
      input.settings,
      input.now,
      input.runId,
    );
    if (evaluation.ranked.length === 0) {
      for (const fallback of wantedAcquireFallbacksOf(query, input.settings)) {
        try {
          const fallbackResult = await input.search(fallback.request);
          const fallbackEvaluation = evaluateCandidates(
            wanted,
            fallback.query,
            fallbackResult.candidates,
            input.settings,
            input.now,
            input.runId,
          );
          if (fallbackEvaluation.candidates.length > 0) {
            evaluation = fallbackEvaluation;
            searchResult = fallbackResult;
          }
        } catch {
          // A failed fallback keeps the previous evaluation's no-match answer.
        }
        if (evaluation.ranked.length > 0) break;
      }
    }
    const approved = evaluation.candidates.filter(
      (entry) => entry.validation.outcome === OUTCOME.approved,
    ).length;
    const rejected = evaluation.candidates.filter(
      (entry) => entry.validation.outcome === OUTCOME.rejected,
    ).length;
    const deferred = evaluation.candidates.filter(
      (entry) => entry.validation.outcome === OUTCOME.deferred,
    ).length;
    const outcome =
      evaluation.candidates.length === 0
        ? DISCOVER_AVAILABILITY_OUTCOME.none
        : evaluation.ranked.length > 0
          ? DISCOVER_AVAILABILITY_OUTCOME.available
          : DISCOVER_AVAILABILITY_OUTCOME["below-quality"];
    items.push({
      season: subject.season,
      subjectId: wanted.subjectId,
      subjectName: wanted.subjectName,
      outcome,
      considered: evaluation.candidates.length,
      approved,
      rejected,
      deferred,
      candidates: orderPreviews(evaluation.previews),
      note: noteOf(searchResult),
    });
  }
  return { outcome: combineOutcomes(items.map((item) => item.outcome)), items };
}
