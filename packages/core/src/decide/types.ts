/**
 * Ranking consumes the engine's verdict; nothing here re-rates a release.
 *
 * `CandidateAssessment` binds release facts to the two records the engine already
 * produced, so the comparator is a pure function of its inputs and a stored row
 * replays exactly. `ComparatorStep` is shared by ranking and upgrading because
 * "why did this win" and "why did this replace my file" must name the same
 * dimensions — two vocabularies would let the two answers disagree.
 */

import type { DownloadProtocol, Gate } from "../domain.js";
import type { PolicyReason, Rating, Validation } from "../engine/types.js";

/** The comparator dimensions, in the order they are applied. */
export type ComparatorStep =
  | "quality"
  | "score"
  /** The edition gained when the operator let it outrank bitrate. */
  | "edition"
  | "revision"
  | "protocol"
  | "seeders"
  | "age"
  | "size"
  | "id";

export interface DecidableRelease {
  readonly indexerId: string;
  readonly protocol: DownloadProtocol;
  readonly sizeBytes: number | null;
  readonly publishedAt?: string | null;
  readonly seeders?: number | null;
  /** Carried for the reference's seeder-then-peers refinement; not yet a step. */
  readonly peerCount?: number | null;
  /** Mirrors `rating.rank` for display; the rating stays authoritative. */
  readonly qualityRank?: number;
  readonly revision?: { version: number; proper: boolean; repack: boolean } | null;
  readonly preferredProtocol?: boolean;
}

export interface CandidateAssessment {
  readonly candidateId: string;
  readonly release: DecidableRelease;
  readonly rating: Rating;
  readonly validation: Validation;
}

export interface RankOptions {
  readonly weights: Readonly<Record<string, number>>;
  readonly preferredProtocol?: DownloadProtocol;
  readonly preferredSizeBytes?: number | null;
  readonly now?: Date;
}

/** A candidate that will not be grabbed this cycle, kept with its verdict. */
export interface ExcludedCandidate {
  readonly candidateId: string;
  readonly outcome: "deferred" | "rejected";
  readonly gate: Gate | null;
  readonly reasons: readonly PolicyReason[];
}

export interface RankResult {
  readonly ranked: readonly CandidateAssessment[];
  readonly excluded: readonly ExcludedCandidate[];
}
