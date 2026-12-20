/**
 * A fixed comparator, applied in order until the first difference.
 *
 * The order is a product decision, not an implementation detail: it is stored
 * with every decision so "why did this win" stays answerable after a tuning
 * change. That also makes every step obligated to be total — one NaN would make
 * the sort's outcome depend on array length — so malformed fields are normalised
 * into their documented "unknown" bucket instead of leaking into arithmetic.
 */

import { DOWNLOAD_PROTOCOL, isDownloadProtocol, OUTCOME, type DownloadProtocol } from "../domain.js";
import { MS_PER_DAY, MS_PER_HOUR } from "../time.js";
import { scoreComponents } from "../score.js";
import type {
  CandidateAssessment,
  ComparatorStep,
  DecidableRelease,
  ExcludedCandidate,
  RankOptions,
  RankResult,
} from "./types.js";

/** The comparator's product order, exported so a decision record can name it. */
export const COMPARATOR_STEPS: readonly ComparatorStep[] = [
  "quality",
  // Revision sits directly under quality: a proper of the same quality is a
  // better artefact, and a format score is a preference, not a correction.
  "revision",
  "score",
  "protocol",
  "seeders",
  "age",
  "size",
  "id",
];

const WEEK_MS = 7 * MS_PER_DAY;
const MONTH_MS = 30 * MS_PER_DAY;
const YEAR_MS = 365 * MS_PER_DAY;

export interface ComparisonOutcome {
  /** < 0 when `left` ranks first, > 0 when `right` does, 0 only for equal ids. */
  readonly order: number;
  /** The first step that differed; null only when the ids are equal. */
  readonly step: ComparatorStep | null;
}

/**
 * `Σ wᵢ·cᵢ` over stored, pre-weight components.
 *
 * Keys are summed in sorted order: two candidates whose components were built in
 * a different key order must produce the same floating-point sum, or an exact tie
 * would be decided by construction order rather than by the comparator.
 *
 * A component without a weight is a configuration error. Treating it as zero
 * would silently drop a scorer's contribution and make the recorded score
 * unreproducible — the one thing storing components pre-weight exists to prevent.
 */
export function weightedScore(
  components: Readonly<Record<string, number>>,
  weights: Readonly<Record<string, number>>,
): number {
  // One implementation, shared with the record, so a stored score and a
  // ranking score can never disagree about the arithmetic.
  return scoreComponents({ ...components }, { ...weights });
}

interface RankContext {
  readonly weights: Readonly<Record<string, number>>;
  readonly preferredProtocol: DownloadProtocol | undefined;
  readonly preferredSizeBytes: number | null;
  readonly nowMs: number;
  readonly scores: Map<CandidateAssessment, number>;
}

function createContext(options: RankOptions): RankContext {
  if (options === null || typeof options !== "object") {
    throw new TypeError("rank options are required");
  }
  const weights = options.weights;
  if (weights === null || typeof weights !== "object") {
    throw new TypeError("rank options need a weights record");
  }
  for (const [component, weight] of Object.entries(weights)) {
    if (typeof weight !== "number" || !Number.isFinite(weight)) {
      throw new TypeError(`weight for ${component} must be a finite number (got ${String(weight)})`);
    }
  }

  const preferredProtocol = options.preferredProtocol;
  if (preferredProtocol !== undefined && !isDownloadProtocol(preferredProtocol)) {
    throw new TypeError(
      `preferredProtocol must be torrent or usenet (got ${String(preferredProtocol)})`,
    );
  }

  const preferredSizeBytes = options.preferredSizeBytes ?? null;
  if (
    preferredSizeBytes !== null &&
    (!Number.isFinite(preferredSizeBytes) || preferredSizeBytes < 0)
  ) {
    throw new TypeError(
      `preferredSizeBytes must be a non-negative number or null (got ${String(preferredSizeBytes)})`,
    );
  }

  const now = options.now;
  const nowMs = now === undefined ? Date.now() : now instanceof Date ? now.getTime() : Number.NaN;
  if (!Number.isFinite(nowMs)) {
    throw new TypeError("options.now must be a valid Date");
  }

  return {
    weights,
    preferredProtocol,
    preferredSizeBytes,
    nowMs,
    scores: new Map<CandidateAssessment, number>(),
  };
}

function scoreOf(candidate: CandidateAssessment, context: RankContext): number {
  const cached = context.scores.get(candidate);
  if (cached !== undefined) return cached;
  const score = weightedScore(candidate.rating.components, context.weights);
  context.scores.set(candidate, score);
  return score;
}

/**
 * A rank outside the rater's contract is "unknown", not a wildcard: the engine
 * validates ranks, but a comparator that trusts an unvalidated number can become
 * non-transitive, and a non-transitive comparator makes the grab order arbitrary.
 */
export function placedQualityRank(rank: number): number {
  return typeof rank === "number" && Number.isInteger(rank) && rank >= -1 ? rank : -1;
}

function compareQuality(left: CandidateAssessment, right: CandidateAssessment): number {
  const a = placedQualityRank(left.rating.rank);
  const b = placedQualityRank(right.rating.rank);
  if (a === b) return 0;
  // Unknown is not "very bad", it is incomparable; it loses to any placed rank.
  if (a === -1) return 1;
  if (b === -1) return -1;
  return a > b ? -1 : 1;
}

function compareScore(
  left: CandidateAssessment,
  right: CandidateAssessment,
  context: RankContext,
): number {
  const a = scoreOf(left, context);
  const b = scoreOf(right, context);
  if (a === b) return 0;
  return a > b ? -1 : 1;
}

interface RevisionShape {
  readonly version: number;
  readonly proper: boolean;
  readonly repack?: boolean;
}

function normaliseRevision(revision: RevisionShape | null | undefined): {
  version: number;
  proper: boolean;
  repack: boolean;
} {
  if (revision === null || revision === undefined) {
    return { version: 0, proper: false, repack: false };
  }
  return {
    version:
      Number.isInteger(revision.version) && revision.version >= 0 ? revision.version : 0,
    proper: revision.proper === true,
    repack: revision.repack === true,
  };
}

/**
 * Proper first, then repack, then version descending.
 *
 * Repack is its own boolean dimension, not a fractional version bump: a repack v0
 * outranks a plain v5, which is the reference's rule that a repack is a distinct
 * re-issue rather than a later revision number.
 */
function compareRevision(
  left: RevisionShape | null | undefined,
  right: RevisionShape | null | undefined,
): number {
  const a = normaliseRevision(left);
  const b = normaliseRevision(right);
  if (a.proper !== b.proper) return a.proper ? -1 : 1;
  // A repack is a redistribution, not a better encode: it is deliberately not
  // a ranking gain, and `decideUpgrade` ignores it for the same reason.
  if (a.version !== b.version) return a.version > b.version ? -1 : 1;
  return 0;
}

function protocolPreferred(
  release: DecidableRelease,
  preferred: DownloadProtocol | undefined,
): boolean {
  // A release-level flag wins: it carries indexer-level preference the profile
  // cannot see. Only when the release is silent does the profile decide.
  if (release.preferredProtocol === true) return true;
  if (release.preferredProtocol === false) return false;
  return preferred !== undefined && release.protocol === preferred;
}

function compareProtocol(
  left: DecidableRelease,
  right: DecidableRelease,
  preferred: DownloadProtocol | undefined,
): number {
  const a = protocolPreferred(left, preferred);
  const b = protocolPreferred(right, preferred);
  if (a === b) return 0;
  return a ? -1 : 1;
}

function seederBand(seeders: number | null | undefined): number {
  if (typeof seeders !== "number" || !Number.isFinite(seeders)) return -1;
  const value = Math.floor(seeders);
  if (value <= 0) return 0;
  if (value <= 2) return 1;
  if (value <= 10) return 2;
  if (value <= 50) return 3;
  return 4;
}

/**
 * Log bands, not raw counts: 1000 seeders must not outrank 900 of them, or one
 * popular release dominates every comparison for the rest of the cycle.
 */
function compareSeeders(left: DecidableRelease, right: DecidableRelease): number {
  // Usenet has no swarm, so the step cannot separate a usenet release from
  // anything; declaring a preferred protocol is the way to express that choice.
  if (left.protocol !== DOWNLOAD_PROTOCOL.torrent || right.protocol !== DOWNLOAD_PROTOCOL.torrent) return 0;
  const a = seederBand(left.seeders);
  const b = seederBand(right.seeders);
  if (a === b) return 0;
  return a > b ? -1 : 1;
}

function ageBand(publishedAt: string | null | undefined, nowMs: number): number {
  if (typeof publishedAt !== "string" || publishedAt.length === 0) return -1;
  const published = Date.parse(publishedAt);
  if (!Number.isFinite(published)) return -1;
  const age = nowMs - published;
  if (age < MS_PER_HOUR) return 0;
  if (age < MS_PER_DAY) return 1;
  if (age < WEEK_MS) return 2;
  if (age < MONTH_MS) return 3;
  if (age < YEAR_MS) return 4;
  return 5;
}

/**
 * Older first, in the reference's six bands (minutes, hours, days, weeks, months,
 * years). An unparseable date is band -1 so it loses to a known one: a missing
 * fact must never win a tie-break.
 */
/**
 * Age only separates two Usenet candidates, youngest first: a shorter retention
 * risk is the point. A torrent's age says nothing about it, so it compares
 * equal and the next step decides.
 */
function compareAge(
  left: CandidateAssessment,
  right: CandidateAssessment,
  nowMs: number,
): number {
  if (left.release.protocol !== DOWNLOAD_PROTOCOL.usenet || right.release.protocol !== DOWNLOAD_PROTOCOL.usenet) return 0;

  const a = ageBand(left.release.publishedAt, nowMs);
  const b = ageBand(right.release.publishedAt, nowMs);
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function knownSize(size: number | null | undefined): number | null {
  return typeof size === "number" && Number.isFinite(size) && size > 0 ? size : null;
}

function compareSize(
  left: number | null | undefined,
  right: number | null | undefined,
  preferredSizeBytes: number | null,
): number {
  const a = knownSize(left);
  const b = knownSize(right);
  if (a === null || b === null) {
    // Unknown is worst in both directions. Scoring it as zero would let an
    // unparsed release win the "closest to preferred" race — the reference's
    // known edge case.
    if (a === b) return 0;
    return a === null ? 1 : -1;
  }
  if (preferredSizeBytes !== null) {
    const distanceA = Math.abs(a - preferredSizeBytes);
    const distanceB = Math.abs(b - preferredSizeBytes);
    if (distanceA !== distanceB) return distanceA < distanceB ? -1 : 1;
  }
  if (a === b) return 0;
  return a > b ? -1 : 1;
}

function compareIds(left: string, right: string): number {
  // Code-unit order, not locale order: a tie-break must not change with the
  // host's locale or the grab order changes after a restart.
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareWithContext(
  left: CandidateAssessment,
  right: CandidateAssessment,
  context: RankContext,
): ComparisonOutcome {
  const quality = compareQuality(left, right);
  if (quality !== 0) return { order: quality, step: "quality" };

  const revision = compareRevision(left.release.revision, right.release.revision);
  if (revision !== 0) return { order: revision, step: "revision" };

  const score = compareScore(left, right, context);
  if (score !== 0) return { order: score, step: "score" };

  const protocol = compareProtocol(left.release, right.release, context.preferredProtocol);
  if (protocol !== 0) return { order: protocol, step: "protocol" };

  const seeders = compareSeeders(left.release, right.release);
  if (seeders !== 0) return { order: seeders, step: "seeders" };

  const age = compareAge(left, right, context.nowMs);
  if (age !== 0) return { order: age, step: "age" };

  const size = compareSize(
    left.release.sizeBytes,
    right.release.sizeBytes,
    context.preferredSizeBytes,
  );
  if (size !== 0) return { order: size, step: "size" };

  const byId = compareIds(left.candidateId, right.candidateId);
  return { order: byId, step: byId === 0 ? null : "id" };
}

/**
 * Pairwise comparison, for a UI that wants to explain two candidates without a
 * full ranking. `assessAll` uses the same function, so the answers cannot drift.
 */
export function compareAssessments(
  left: CandidateAssessment,
  right: CandidateAssessment,
  options: RankOptions,
): ComparisonOutcome {
  return compareWithContext(left, right, createContext(options));
}

/**
 * Order the survivors and partition the rest.
 *
 * Excluded candidates are returned rather than dropped: "seen and rejected" and
 * "never seen" are different facts, and only the first can be tuned.
 */
export function assessAll(
  candidates: readonly CandidateAssessment[],
  options: RankOptions,
): RankResult {
  const context = createContext(options);
  // Score everything before sorting: a missing weight is a configuration error
  // and must surface once, up front, not halfway through a sort that has already
  // moved rows.
  for (const candidate of candidates) scoreOf(candidate, context);

  const ranked: CandidateAssessment[] = [];
  const excluded: ExcludedCandidate[] = [];
  for (const candidate of candidates) {
    const validation = candidate.validation;
    const outcome = validation.outcome;
    if (outcome === OUTCOME.approved) {
      ranked.push(candidate);
      continue;
    }
    excluded.push({
      candidateId: candidate.candidateId,
      outcome,
      gate: validation.gate,
      reasons: validation.reasons,
    });
  }

  ranked.sort((left, right) => compareWithContext(left, right, context).order);
  // Rejections are records too; ordering them by identity keeps a replay of the
  // same cycle identical however the indexer responses happened to arrive.
  excluded.sort((left, right) => compareIds(left.candidateId, right.candidateId));

  return { ranked, excluded };
}

export interface WinExplanation {
  readonly winner: string;
  readonly beats: readonly { readonly candidateId: string; readonly reason: ComparatorStep }[];
}

/**
 * Name the step that decided each pairwise loss. A grab that cannot be explained
 * from a stored comparator step is a grab nobody can defend in an issue tracker.
 */
export function explainWin(
  ranked: readonly CandidateAssessment[],
  options: RankOptions,
): WinExplanation {
  const winner = ranked[0];
  if (winner === undefined) {
    throw new RangeError("explainWin needs at least one ranked candidate");
  }

  const seen = new Set<string>();
  for (const candidate of ranked) {
    if (seen.has(candidate.candidateId)) {
      throw new TypeError(
        `candidateId ${candidate.candidateId} appears twice in the ranked list`,
      );
    }
    seen.add(candidate.candidateId);
  }

  const context = createContext(options);
  const beats = ranked.slice(1).map((candidate) => {
    const outcome = compareWithContext(winner, candidate, context);
    if (outcome.order >= 0 || outcome.step === null) {
      throw new Error(
        `ranked list is not in comparator order: ${winner.candidateId} does not beat ${candidate.candidateId}`,
      );
    }
    return { candidateId: candidate.candidateId, reason: outcome.step };
  });

  return { winner: winner.candidateId, beats };
}
