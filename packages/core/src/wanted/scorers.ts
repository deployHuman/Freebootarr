/**
 * Scorers shared by discovery domains.
 *
 * A discovery policy scores signals, not file quality: relevance, popularity,
 * chart placement, radio plays and recency. The quality ladder belongs to
 * acquisition, where a file already exists to judge. Keeping the two apart
 * means "which release is interesting" and "which copy is best" cannot
 * silently reuse each other's axes.
 *
 * Every scorer returns 0..1. Missing evidence is zero, not a guessed middle:
 * the weighted floor is where weak evidence is supposed to disappear.
 */

import type { Scorer, Rater } from "../engine/types.js";
import { recencyComponent } from "../decisions.js";
import { genreMatchFor, type GenreMatch } from "../taste/index.js";

export function fieldScorer<TCandidate>(
  component: string,
  read: (candidate: TCandidate) => number | undefined,
): Scorer<TCandidate> {
  return {
    id: `wanted.${component}`,
    version: 1,
    component,
    score(candidate: TCandidate): number {
      const value = read(candidate);
      if (typeof value !== "number" || !Number.isFinite(value)) return 0;
      return Math.min(1, Math.max(0, value));
    },
  };
}

export interface TasteRelevanceOptions<TCandidate> {
  /** The active genre map: extras already at 1.0, exclusions already removed. */
  readonly genres: Readonly<Record<string, number>>;
  readonly readRelevance: (candidate: TCandidate) => number | undefined;
  readonly readGenres: (candidate: TCandidate) => readonly string[] | undefined;
}

/**
 * Relevance with the person's taste folded in.
 *
 * A stored genre weight is relative — the default map tops out at 6.0 — not a
 * 0..1 component, so it cannot be used as a score directly. Dividing by the
 * largest active weight maps the strongest genre a person chose to 1.0 and the
 * rest proportionally, without inventing a cap the settings do not have; when
 * every active weight is below 1.0, the divisor is 1.0 so the genre evidence
 * still means something.
 *
 * The source's own relevance is kept and genre evidence can only raise it: a
 * release that already looks relevant does not become worse because its tags
 * are not in the taste. A tag that only names a family of the preferred genre
 * ("Metal" beside a "power metal" gain) is damped by `GENRE_FAMILY_CONFIDENCE`,
 * so it ranks below a release whose tag names the genre itself. An excluded
 * genre contributes nothing because the map it is looked up in has already
 * been through `activeGenres`; a candidate with no genres keeps its own signal
 * unchanged.
 */
export function tasteRelevanceScorer<TCandidate>(
  options: TasteRelevanceOptions<TCandidate>,
): Scorer<TCandidate> {
  const maxWeight = maximumTasteWeight(options.genres);
  return {
    id: "wanted.relevance",
    version: 1,
    component: "relevance",
    score(candidate: TCandidate): number {
      return tasteRelevanceEvidence(options.readRelevance(candidate), options.readGenres(candidate), options.genres, maxWeight).score;
    },
  };
}

function maximumTasteWeight(genres: Readonly<Record<string, number>>): number {
  return Math.max(1, ...Object.values(genres));
}

/** What the taste added to a release: the best matched gain and how it matched. */
export interface TasteRelevanceEvidence {
  /** The relevance component in 0..1. */
  readonly score: number;
  /**
   * The label for an explanation: the release's own tag when it names the
   * genre, or the preferred key when a broad family tag maps to it.
   */
  readonly genre: string | null;
  /** The preferred key whose gain matched, when the taste drove the score. */
  readonly key: string | null;
  /** That key's stored gain, before any family damping. */
  readonly gain: number | null;
  /** True when the release's tag named a broader family than the key. */
  readonly family: boolean;
  /** The release's tag that matched. */
  readonly tag: string | null;
}

export function tasteRelevanceEvidence(
  own: number | undefined,
  tags: readonly string[] | undefined,
  genres: Readonly<Record<string, number>>,
  maxWeight = maximumTasteWeight(genres),
): TasteRelevanceEvidence {
  const source = typeof own === "number" && Number.isFinite(own) ? own : 0;
  let best: { match: GenreMatch; tag: string } | null = null;
  for (const raw of tags ?? []) {
    if (typeof raw !== "string") continue;
    const match = genreMatchFor(raw, genres);
    if (match === null) continue;
    if (best !== null && match.weight <= best.match.weight) continue;
    best = { match, tag: raw.trim() };
  }
  const genreScore = best === null ? 0 : best.match.weight / maxWeight;
  const score = Math.min(1, Math.max(source, genreScore));
  if (best === null || genreScore < source) {
    return { score, genre: null, key: null, gain: null, family: false, tag: null };
  }
  const { match, tag } = best;
  const gain = genres[match.key];
  return {
    score,
    genre: match.family ? match.key : tag,
    key: match.key,
    gain: typeof gain === "number" && Number.isFinite(gain) ? gain : null,
    family: match.family,
    tag,
  };
}

/**
 * Recency is the shared clamp, not a local formula: the 0.5 floor keeps day six
 * of a seven-day window alive, and the 1.0 cap stops a future-dated pre-order
 * outranking a release out today. A missing or unparseable date has no recency
 * evidence, so it scores zero; `date_precision` is the gate for an invalid one.
 */
export function recencyScorer<TCandidate>(
  readDate: (candidate: TCandidate) => string | undefined,
  now: string,
  lookbackDays: number,
): Scorer<TCandidate> {
  return {
    id: "wanted.recency",
    version: 1,
    component: "recency",
    score(candidate: TCandidate): number {
      const released = readDate(candidate);
      if (typeof released !== "string" || released.trim().length === 0) return 0;
      try {
        return recencyComponent(released, now, lookbackDays);
      } catch {
        return 0;
      }
    },
  };
}

/**
 * Discovery has no ordinal quality ladder: the weighted score is the ordering.
 * The record still wants a rater placement, so this says exactly that instead
 * of inventing tiers that no rule reads.
 */
export function unrankedRater<TCandidate>(id: string): Rater<TCandidate> {
  return {
    id,
    version: 1,
    rate() {
      return { rank: 0, label: "unranked" };
    },
  };
}
