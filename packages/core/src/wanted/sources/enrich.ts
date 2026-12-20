/**
 * Folding popularity, airplay, chart and tag evidence into release candidates.
 *
 * The sources answer "what exists"; these signals answer "is anyone paying
 * attention". They are merged before scoring because the policy scores one
 * candidate object and must not know which source contributed which number.
 *
 * Every function here is pure. The network work lives in `signals.ts` and the
 * composition, so the merge rules can be exercised without a clock or a host.
 */

import type { MusicReleaseCandidate } from "../domains/music.js";
import { normaliseMbid } from "../../taste/index.js";
import { normaliseArtistName } from "./signals.js";

/** Signal maps after normalisation: every value is a 0..1 component. */
export interface MusicSignalScores {
  /** Artist MBID -> popularity component. */
  readonly popularity: ReadonlyMap<string, number>;
  /** Normalised artist name -> airplay component. */
  readonly radio: ReadonlyMap<string, number>;
  /** Normalised artist name -> chart component. */
  readonly chart: ReadonlyMap<string, number>;
  /** Artist MBID -> MusicBrainz tag names. */
  readonly genres: ReadonlyMap<string, readonly string[]>;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/**
 * Divide raw listen counts by the largest count in the same map.
 *
 * This is the deployed scoring: popularity and airplay are relative to the
 * busiest artist of the run, not to an absolute number that changes with the
 * size of the chart. An empty or all-zero map stays empty.
 */
export function normaliseSignalCounts(
  raw: ReadonlyMap<string, number>,
): ReadonlyMap<string, number> {
  let max = 0;
  for (const value of raw.values()) {
    if (Number.isFinite(value) && value > max) max = value;
  }
  if (max <= 0) return new Map();
  const out = new Map<string, number>();
  for (const [key, value] of raw) {
    if (!Number.isFinite(value) || value <= 0) continue;
    out.set(key, clamp01(value / max));
  }
  return out;
}

/**
 * A ranked chart placing as a 0..1 component.
 *
 * Rank `best` is 1.0 and the tail decays over roughly nine multiples of the
 * best rank, matching the deployed formula. A rank outside that tail is zero;
 * a missing rank is zero, not a guessed middle.
 */
export function chartScoreFor(rank: number | undefined, best: number): number {
  if (typeof rank !== "number" || !Number.isFinite(rank) || rank <= 0) return 0;
  if (!Number.isFinite(best) || best <= 0) return 0;
  return clamp01(1 - (rank - best) / (best * 9 + 1));
}

/** Normalise a name-keyed rank map, using the best (lowest) rank as the head. */
export function chartScores(
  ranks: ReadonlyMap<string, number>,
): ReadonlyMap<string, number> {
  let best = 0;
  for (const rank of ranks.values()) {
    if (!Number.isFinite(rank) || rank <= 0) continue;
    if (best === 0 || rank < best) best = rank;
  }
  if (best === 0) return new Map();
  const out = new Map<string, number>();
  for (const [key, rank] of ranks) {
    const score = chartScoreFor(rank, best);
    if (score > 0) out.set(key, score);
  }
  return out;
}

function mergedGenres(
  candidate: MusicReleaseCandidate,
  tags: readonly string[] | undefined,
): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...(candidate.genres ?? []), ...(tags ?? [])]) {
    if (typeof raw !== "string") continue;
    const genre = raw.trim();
    const key = genre.toLowerCase();
    if (genre.length === 0 || seen.has(key)) continue;
    seen.add(key);
    out.push(genre);
  }
  return out;
}

/**
 * Apply the signal bundle to one candidate.
 *
 * Source evidence wins where it exists: a chart album already carries its own
 * placing, and a candidate that arrived with a relevance number keeps it. The
 * signals only fill a gap or raise a field, so two sources contributing the
 * same release cannot make it worse.
 */
export function enrichMusicCandidate(
  candidate: MusicReleaseCandidate,
  signals: MusicSignalScores,
): MusicReleaseCandidate {
  const artistId = normaliseMbid(candidate.artistId);
  const artistKey = normaliseArtistName(candidate.artist ?? "");
  const tags = artistId.length > 0 ? signals.genres.get(artistId) : undefined;
  const genres = mergedGenres(candidate, tags);

  const popularity =
    artistId.length > 0 ? signals.popularity.get(artistId) : undefined;
  const radio = artistKey.length > 0 ? signals.radio.get(artistKey) : undefined;
  const chart = artistKey.length > 0 ? signals.chart.get(artistKey) : undefined;

  return {
    ...candidate,
    ...(genres.length > 0 ? { genres } : {}),
    ...(popularity === undefined
      ? {}
      : { popularity: Math.max(candidate.popularity ?? 0, popularity) }),
    ...(radio === undefined ? {} : { radio: Math.max(candidate.radio ?? 0, radio) }),
    ...(candidate.chart !== undefined
      ? {}
      : chart === undefined
        ? {}
        : { chart }),
  };
}

export function enrichMusicCandidates(
  candidates: readonly MusicReleaseCandidate[],
  signals: MusicSignalScores,
): readonly MusicReleaseCandidate[] {
  return candidates.map((candidate) => enrichMusicCandidate(candidate, signals));
}
