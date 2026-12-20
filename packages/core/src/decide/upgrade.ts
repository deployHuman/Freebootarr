/**
 * Upgrading is a monotonicity problem, not a ranking one.
 *
 * A grab that is not *strictly* better than the file on disk re-grabs the same
 * release every cycle: same candidate, same comparison, same verdict. So every
 * gain must be provable from what the import record stores, and a dimension the
 * record cannot store cannot be a gain.
 *
 * Callers pass the cycle's approved candidate: admissibility is the profile
 * validator's verdict, not this comparison's. That is why a downgrade is reported
 * as `upgrade_denied` rather than `quality_not_allowed`.
 *
 * The import plan is a caller: an occupied target is only replaced when this
 * function says upgrade, and its gate and reason travel in the refusal or in
 * the plan step so "kept because" and "upgrading because" are answerable.
 */

import { GATE, type Gate } from "../domain.js";
import { placedQualityRank, weightedScore } from "./rank.js";
import { EDITION_COMPONENT } from "../engine/scorers.js";
import type { CandidateAssessment, ComparatorStep, DecidableRelease, RankOptions } from "./types.js";

/** What the database remembers about the file that is already imported. */
export interface ExistingFile {
  qualityRank: number;
  /** No repack flag: an import cannot record one, so it cannot prove one applied. */
  revision?: { version: number; proper: boolean } | null;
  components?: Readonly<Record<string, number>> | null;
  importedAt?: string | null;
  /**
   * The rater that produced `qualityRank`. A rank is ordinal, so inserting a
   * ladder step shifts every stored rank; comparing across versions would call
   * a downgrade an upgrade. Record it at import and pass it back.
   */
  raterId?: string | null;
  raterVersion?: number | null;
}

export type UpgradeOptions = RankOptions & {
  readonly minimumScoreIncrement?: number;
  readonly upgradesAllowed?: boolean;
  /** Ordinal rank at which custom-format scoring stops upgrading. */
  readonly formatCutoffRank?: number | null;
  /**
   * `media.<type>.quality.cutoff`: once the imported file is at or above this
   * ordinal quality rank, a higher-quality candidate is refused with
   * `cutoff_met`. Revisions and format scoring are separate questions.
   */
  readonly qualityCutoffRank?: number | null;
  /**
   * `media.<type>.edition_outranks_bitrate`. Off by default: bitrate and format
   * win, and a *different* edition is not a reason to replace a better encode.
   * On, a strictly better edition becomes the reason — the music upgrade path,
   * where a remaster at a lower bitrate is the thing the person wants.
   */
  readonly editionOutranksBitrate?: boolean;
};

export type UpgradeDecision =
  | { readonly upgrade: true; readonly because: ComparatorStep }
  | { readonly upgrade: false; readonly gate: Gate; readonly reason: string };

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * How much better the candidate's edition scores than the file's.
 *
 * `existing.components` is null for a pre-format import, which is scored as zero
 * everywhere else in this function; the same choice here would make any scored
 * edition look like a gain, so an absent record is **no** gain — an edition is
 * not provable without something to compare against.
 */
function editionGain(
  candidate: Readonly<Record<string, number>> | null | undefined,
  existing: Readonly<Record<string, number>> | null | undefined,
): number {
  if (candidate === null || candidate === undefined) return 0;
  if (existing === null || existing === undefined) return 0;
  return (candidate[EDITION_COMPONENT] ?? 0) - (existing[EDITION_COMPONENT] ?? 0);
}

function refuse(gate: Gate, reason: string): UpgradeDecision {
  return { upgrade: false, gate, reason };
}

function normaliseVersion(version: number | undefined): number {
  return typeof version === "number" && Number.isInteger(version) && version >= 0 ? version : 0;
}

/**
 * < 0 when the candidate revision is better, > 0 when the file's is.
 *
 * Repack is deliberately not a gain: the import record has no repack flag, so a
 * repack can never be recorded as applied, and counting it would re-download the
 * same release after every import.
 */
function compareRevisionForUpgrade(
  candidate: DecidableRelease["revision"],
  existing: ExistingFile["revision"],
): number {
  const a = { proper: candidate?.proper === true, version: normaliseVersion(candidate?.version) };
  const b = { proper: existing?.proper === true, version: normaliseVersion(existing?.version) };
  if (a.proper !== b.proper) return a.proper ? -1 : 1;
  if (a.version !== b.version) return a.version > b.version ? -1 : 1;
  return 0;
}

function describeRevision(revision: ExistingFile["revision"]): string {
  if (revision === null || revision === undefined) return "no revision";
  return `v${normaliseVersion(revision.version)}${revision.proper ? " proper" : ""}`;
}

/**
 * A proper for a file imported more than a week ago is refused: a proper that
 * late is usually a different edition or a bad import, and accepting it starts a
 * proper/non-proper ping-pong. An unparseable import date cannot prove lateness,
 * so it does not block.
 */
function isLateProper(
  candidate: DecidableRelease["revision"],
  existing: ExistingFile,
  nowMs: number,
): boolean {
  const isProperGain = candidate?.proper === true && existing.revision?.proper !== true;
  if (!isProperGain) return false;
  const importedAt = existing.importedAt;
  if (typeof importedAt !== "string" || importedAt.length === 0) return false;
  const importedMs = Date.parse(importedAt);
  if (!Number.isFinite(importedMs)) return false;
  return nowMs - importedMs > WEEK_MS;
}

export function decideUpgrade(input: {
  candidate: CandidateAssessment;
  existing: ExistingFile;
  options: UpgradeOptions;
}): UpgradeDecision {
  const { candidate, existing, options } = input;

  if (options === null || typeof options !== "object") {
    throw new TypeError("upgrade options are required");
  }
  const weights = options.weights;
  if (weights === null || typeof weights !== "object") {
    throw new TypeError("upgrade options need a weights record");
  }

  const increment = options.minimumScoreIncrement ?? 0;
  if (!Number.isFinite(increment) || increment < 0) {
    throw new TypeError(
      `minimumScoreIncrement must be a non-negative number (got ${String(options.minimumScoreIncrement)})`,
    );
  }

  const formatCutoff = options.formatCutoffRank ?? null;
  if (formatCutoff !== null && (!Number.isInteger(formatCutoff) || formatCutoff < 0)) {
    throw new TypeError(
      `formatCutoffRank must be a non-negative integer or null (got ${String(options.formatCutoffRank)})`,
    );
  }
  const qualityCutoff = options.qualityCutoffRank ?? null;
  if (qualityCutoff !== null && (!Number.isInteger(qualityCutoff) || qualityCutoff < 0)) {
    throw new TypeError(
      `qualityCutoffRank must be a non-negative integer or null (got ${String(options.qualityCutoffRank)})`,
    );
  }

  const now = options.now;
  const nowMs = now === undefined ? Date.now() : now instanceof Date ? now.getTime() : Number.NaN;
  if (!Number.isFinite(nowMs)) {
    throw new TypeError("options.now must be a valid Date");
  }

  if (options.upgradesAllowed === false) {
    return refuse(GATE.upgradeDenied, "upgrades are disabled for this profile");
  }

  // A rank means nothing without the ladder that produced it. When both sides
  // name a rater and they differ, refuse rather than compare two orderings.
  if (
    existing.raterId != null &&
    existing.raterVersion != null &&
    (existing.raterId !== candidate.rating.raterId ||
      existing.raterVersion !== candidate.rating.raterVersion)
  ) {
    return refuse(
      GATE.upgradeDenied,
      `the imported file was ranked by ${existing.raterId} v${existing.raterVersion}; ` +
        `the candidate by ${candidate.rating.raterId} v${candidate.rating.raterVersion}. ` +
        `Re-rank the existing file before comparing`,
    );
  }

  const candidateRank = placedQualityRank(candidate.rating.rank);
  const existingRank = placedQualityRank(existing.qualityRank);

  if (existingRank === -1) {
    // Without a known baseline no gain can be proven monotonic, so a replacement
    // could oscillate between two unparseable files forever.
    return refuse(GATE.upgradeDenied, "the imported file has no known quality to improve on");
  }

  if (candidateRank > existingRank) {
    if (qualityCutoff !== null && existingRank >= qualityCutoff) {
      return refuse(
        GATE.cutoffMet,
        `the imported file is at the quality cutoff (rank ${existingRank} >= ${qualityCutoff})`,
      );
    }
    return { upgrade: true, because: "quality" };
  }
  // A downgrade is denied here, not reported as "quality not allowed": whether
  // the quality is admissible is the profile's verdict, not this comparison's.
  //
  // Unless the operator let an edition outrank bitrate — then the comparison
  // falls through to the edition branch below, which demands a *strict* gain in
  // the edition component. Falling through to the score path would not work:
  // a lower rank usually means a negative total gain, and the score path would
  // refuse the very replacement the setting asks for.
  const lowerQuality = candidateRank < existingRank;
  if (lowerQuality && options.editionOutranksBitrate !== true) {
    return refuse(
      GATE.upgradeDenied,
      `existing file is quality rank ${existingRank}; candidate is rank ${candidateRank}`,
    );
  }

  const revision = compareRevisionForUpgrade(candidate.release.revision, existing.revision);
  if (revision > 0) {
    return refuse(
      GATE.revisionNotBetter,
      `existing file already has ${describeRevision(existing.revision)}`,
    );
  }
  if (revision < 0) {
    if (isLateProper(candidate.release.revision, existing, nowMs)) {
      return refuse(
        GATE.upgradeDenied,
        "a proper for a file imported more than a week ago is not taken",
      );
    }
    return { upgrade: true, because: "revision" };
  }

  // The format cutoff stops custom-format gains only. A revision or quality gain
  // is still real, and refusing those is what "cutoff" in the reference does not
  // mean.
  if (formatCutoff !== null && existingRank >= formatCutoff) {
    return refuse(
      GATE.upgradeDenied,
      `the imported file is at the format cutoff (rank ${existingRank} >= ${formatCutoff})`,
    );
  }

  if (lowerQuality) {
    // Reaching here means the operator let an edition outrank bitrate, so the
    // edition is the whole reason. A gain in any *other* component — a better
    // release group, a preferred language — is not a licence to lose bitrate.
    const gained = editionGain(candidate.rating.components, existing.components);
    if (!(gained > 0)) {
      return refuse(
        GATE.upgradeDenied,
        `candidate is quality rank ${candidateRank} against ${existingRank} and its edition is not better`,
      );
    }
    return { upgrade: true, because: "edition" };
  }

  const candidateScore = weightedScore(candidate.rating.components, weights);
  // No component record means a pre-format import. Scoring it as zero lets a
  // scored candidate beat it once; anything else would freeze the library.
  const existingScore =
    existing.components === null || existing.components === undefined
      ? 0
      : weightedScore(existing.components, weights);

  const gain = candidateScore - existingScore;
  if (gain <= 0) {
    return gain === 0
      ? refuse(GATE.alreadyImported, `the imported file already scores ${existingScore}`)
      : refuse(
          GATE.upgradeDenied,
          `candidate scores ${candidateScore}, below the imported ${existingScore}`,
        );
  }
  if (gain < increment) {
    return refuse(
      GATE.formatScoreImprovementTooSmall,
      `score gain ${gain} is below the required increment ${increment}`,
    );
  }

  return { upgrade: true, because: "score" };
}
