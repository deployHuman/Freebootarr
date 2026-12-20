/**
 * Candidate assessment and ranking for the wanted acquisition pass.
 *
 * Turns a wanted item plus its search results into ranked candidates,
 * decisions and previews. It never imports the orchestrator, so the dependency
 * edge stays one-way.
 */

import {
  categoryRootOf,
  type Release,
} from "../indexers/index.js";
import { infoHashOf, type SearchCandidate } from "../search/index.js";
import { createMoviePolicy } from "../engine/media/movie.js";
import { createMusicPolicy } from "../engine/media/music.js";
import { createTvPolicy } from "../engine/media/tv.js";
import type { PolicyReason, Rating, Validation } from "../engine/types.js";
import { ACTION, GATE, OUTCOME } from "../domain.js";
import { mediaQualityGateReasons } from "../media/index.js";
import { assessAll } from "../decide/rank.js";
import type { CandidateAssessment } from "../decide/types.js";
import {
  releaseLedgerVerdict,
  type DecisionInput,
} from "../decisions.js";
import type { Settings } from "../settings/specs.js";
import { WANTED_QUALITY_BEST, type WantedItem } from "./types.js";
import {
  containsTokens,
  extractMusicQuality,
  MEDIA_CATEGORY_ROOT,
  movieCandidateOf,
  movieQualityOf,
  movieReleaseYearOf,
  musicCandidateOf,
  musicReleaseMatches,
  releaseTokens,
  tvCandidateOf,
  tvFactsMatchRelease,
  tvReleaseFacts,
  type ExtractedMovieQuality,
  type ExtractedTvQuality,
  type MovieWantedQuery,
  type MusicWantedQuery,
  type TvWantedQuery,
  type WantedAcquireCandidateQuality,
} from "./acquire-match.js";
import { combineValidation, qualityOfRating, ratingDecisionScore } from "./rating.js";
import type { WantedAcquireCandidatePreview } from "./acquire-types.js";
import type { WantedAcquireQuery } from "./acquire-evaluate-query.js";

const ACQUIRE_SOURCE = Object.freeze({
  category: "wanted.acquire.category",
  match: "wanted.acquire.match",
  year: "wanted.acquire.year",
  seeders: "wanted.acquire.seeders",
  ledgerAlreadyImported: "wanted.acquire.ledger.already-imported",
  ledgerAlreadyGrabbed: "wanted.acquire.ledger.already-grabbed",
  ledgerAttemptsExhausted: "wanted.acquire.ledger.attempts-exhausted",
} as const);

export interface EvaluatedCandidate {
  readonly candidate: SearchCandidate;
  readonly rating: Rating;
  readonly validation: Validation;
  readonly quality: WantedAcquireCandidateQuality;
  readonly decision: DecisionInput;
  readonly assessment: CandidateAssessment;
}

export interface CandidateEvaluation {
  readonly candidates: readonly EvaluatedCandidate[];
  readonly ranked: readonly EvaluatedCandidate[];
  readonly previews: readonly WantedAcquireCandidatePreview[];
}

function categoryFamilyReason(
  release: Release,
  root: number,
  family: string,
): PolicyReason | null {
  if (release.categories.some((id) => categoryRootOf(id) === root)) return null;
  return {
    code: GATE.releaseRejected,
    severity: "reject",
    message: `release is not filed in the ${family} category family`,
    source: ACQUIRE_SOURCE.category,
  };
}

export function candidatePreview(evaluated: EvaluatedCandidate): WantedAcquireCandidatePreview {
  const firstReason = evaluated.validation.reasons[0] ?? null;
  return {
    indexerId: evaluated.candidate.origin.indexerId,
    indexerName: evaluated.candidate.sources[0]?.indexerName ?? null,
    guid: evaluated.candidate.origin.release.guid,
    infoHash: infoHashOf(evaluated.candidate.origin.release),
    title: evaluated.candidate.origin.release.title,
    sizeBytes: evaluated.candidate.origin.release.sizeBytes,
    seeders: evaluated.candidate.origin.release.seeders,
    quality: evaluated.quality,
    rating: qualityOfRating(evaluated.rating),
    outcome:
      evaluated.validation.outcome === OUTCOME.approved
        ? OUTCOME.approved
        : evaluated.validation.outcome === OUTCOME.deferred
          ? OUTCOME.deferred
          : OUTCOME.rejected,
    gate: evaluated.validation.gate,
    reason: firstReason?.message ?? null,
    reasonCode: firstReason?.code ?? null,
    reasonSource: firstReason?.source ?? null,
    grabbed: null,
    inClient: false,
  };
}

function toAssessment(
  candidate: SearchCandidate,
  rating: Rating,
  validation: Validation,
): CandidateAssessment {
  const release = candidate.origin.release;
  return {
    candidateId: candidate.id,
    release: {
      indexerId: candidate.origin.indexerId,
      protocol: release.protocol,
      sizeBytes: release.sizeBytes,
      publishedAt: release.publishedAt,
      seeders: release.seeders,
      qualityRank: rating.rank,
    },
    rating,
    validation,
  };
}

interface CandidateEvaluationFacts {
  readonly rating: Rating;
  readonly policyValidation: Validation;
  readonly extraReasons: readonly PolicyReason[];
  readonly quality: WantedAcquireCandidateQuality;
}

function evaluateCandidate(
  wanted: WantedItem,
  candidate: SearchCandidate,
  facts: CandidateEvaluationFacts,
  settings: Settings,
  now: string,
  runId: string,
): EvaluatedCandidate {
  const release = candidate.origin.release;
  const attemptBound = settings.downloads.attempts;
  const extra: PolicyReason[] = [...facts.extraReasons];
  if (release.seeders !== null && release.seeders < settings.indexers.minimum_seeders) {
    extra.push({
      code: GATE.seedersBelowMin,
      severity: "reject",
      message: `release has ${release.seeders} seeders; the minimum is ${settings.indexers.minimum_seeders}`,
      source: ACQUIRE_SOURCE.seeders,
    });
  }
  // "best" explicitly asks for the highest-quality release there is, even
  // above a ceiling the media type otherwise enforces.
  if (wanted.quality !== WANTED_QUALITY_BEST) {
    extra.push(...mediaQualityGateReasons(facts.rating, wanted.mediaType, settings));
  }

  const verdict = releaseLedgerVerdict(
    {
      indexerId: candidate.origin.indexerId,
      guid: release.guid,
      infoHash: infoHashOf(release),
      sizeBytes: release.sizeBytes,
    },
    { attemptBound },
  );
  let validation = combineValidation(facts.policyValidation, extra);
  if (verdict.status !== "allowed") {
    const gate =
      verdict.status === "already_imported" ? GATE.alreadyImported : GATE.blocklisted;
    const identity = verdict.release.identity ?? "an unknown identity";
    const detail =
      verdict.status === "already_imported"
        ? `already_imported: release ${identity} already has a library row`
        : verdict.status === "attempts_exhausted"
          ? `attempts_exhausted: release ${identity} has ${verdict.attempts} failed attempts and the bound is ${attemptBound}`
          : `already_grabbed: release ${identity} was already approved or grabbed`;
    const source =
      verdict.status === "already_imported"
        ? ACQUIRE_SOURCE.ledgerAlreadyImported
        : verdict.status === "attempts_exhausted"
          ? ACQUIRE_SOURCE.ledgerAttemptsExhausted
          : ACQUIRE_SOURCE.ledgerAlreadyGrabbed;
    validation = {
      outcome: OUTCOME.rejected,
      gate,
      reasons: [
        { code: gate, severity: "reject", message: detail, source },
        ...validation.reasons,
      ],
    };
  }

  const decision: DecisionInput = {
    at: now,
    mediaType: wanted.mediaType,
    subjectKind: wanted.subjectKind,
    subjectId: wanted.subjectId,
    subjectName: wanted.subjectName,
    action: ACTION.grab,
    outcome: validation.outcome,
    gate: validation.gate,
    reasons: validation.reasons,
    quality: qualityOfRating(facts.rating),
    ...ratingDecisionScore(facts.rating, settings),
    runId,
    release: {
      indexerId: candidate.origin.indexerId,
      guid: release.guid,
      infoHash: infoHashOf(release),
      sizeBytes: release.sizeBytes,
    },
  };

  return {
    candidate,
    rating: facts.rating,
    validation,
    quality: facts.quality,
    decision,
    assessment: toAssessment(candidate, facts.rating, validation),
  };
}

function evaluateEachCandidate(
  wanted: WantedItem,
  candidates: readonly SearchCandidate[],
  settings: Settings,
  now: string,
  runId: string,
  assess: (release: Release) => CandidateEvaluationFacts,
): EvaluatedCandidate[] {
  return candidates.map((candidate) =>
    evaluateCandidate(wanted, candidate, assess(candidate.origin.release), settings, now, runId),
  );
}

function evaluateMusicCandidates(
  wanted: WantedItem,
  query: MusicWantedQuery,
  candidates: readonly SearchCandidate[],
  settings: Settings,
  now: string,
  runId: string,
): EvaluatedCandidate[] {
  const policy = createMusicPolicy();
  const wantedName = `${query.artist.length > 0 ? `${query.artist} — ` : ""}${query.title}`;

  return evaluateEachCandidate(wanted, candidates, settings, now, runId, (release) => {
    const quality = extractMusicQuality(release);
    const engineCandidate = musicCandidateOf(release, quality);
    const extra: PolicyReason[] = [];
    const category = categoryFamilyReason(release, MEDIA_CATEGORY_ROOT.music, "music");
    if (category !== null) extra.push(category);
    if (!musicReleaseMatches(query, release.title)) {
      extra.push({
        code: GATE.releaseRejected,
        severity: "reject",
        message: `release title "${release.title}" does not match ${wantedName}`,
        source: ACQUIRE_SOURCE.match,
      });
    }
    return {
      rating: policy.rate(engineCandidate),
      policyValidation: policy.validate(engineCandidate),
      extraReasons: extra,
      quality,
    };
  });
}

function evaluateMovieCandidates(
  wanted: WantedItem,
  query: MovieWantedQuery,
  candidates: readonly SearchCandidate[],
  settings: Settings,
  now: string,
  runId: string,
): EvaluatedCandidate[] {
  const policy = createMoviePolicy();
  const wantedName = query.year === null ? query.title : `${query.title} (${query.year})`;

  return evaluateEachCandidate(wanted, candidates, settings, now, runId, (release) => {
    const quality = movieQualityOf(release.title);
    const releaseYear = movieReleaseYearOf(release.title);
    const engineCandidate = movieCandidateOf(release, quality, releaseYear);
    const extra: PolicyReason[] = [];
    const category = categoryFamilyReason(release, MEDIA_CATEGORY_ROOT.movie, "movie");
    if (category !== null) extra.push(category);
    if (!containsTokens(releaseTokens(release.title), releaseTokens(query.title))) {
      extra.push({
        code: GATE.releaseRejected,
        severity: "reject",
        message: `release title "${release.title}" does not match ${wantedName}`,
        source: ACQUIRE_SOURCE.match,
      });
    } else if (query.year !== null && releaseYear !== null && releaseYear !== query.year) {
      extra.push({
        code: GATE.releaseRejected,
        severity: "reject",
        message: `release year ${releaseYear} does not match the wanted year ${query.year}`,
        source: ACQUIRE_SOURCE.year,
      });
    }

    const previewQuality: ExtractedMovieQuality = {
      ...(quality.source === null ? {} : { source: quality.source }),
      ...(quality.resolution === null ? {} : { resolution: quality.resolution }),
    };
    return {
      rating: policy.rate(engineCandidate),
      policyValidation: policy.validate(engineCandidate),
      extraReasons: extra,
      quality: previewQuality,
    };
  });
}

function evaluateTvCandidates(
  wanted: WantedItem,
  query: TvWantedQuery,
  candidates: readonly SearchCandidate[],
  settings: Settings,
  now: string,
  runId: string,
): EvaluatedCandidate[] {
  const policy = createTvPolicy();
  const season = query.season;
  const episodeText =
    query.episodes.length > 0 ? `E${query.episodes.join(",")}` : "";
  const coordinates =
    query.absolute !== null
      ? `#${query.absolute}`
      : season === null
        ? ""
        : `S${String(season).padStart(2, "0")}${episodeText}`;
  const wantedName = coordinates.length === 0 ? query.seriesTitle : `${query.seriesTitle} ${coordinates}`;

  return evaluateEachCandidate(wanted, candidates, settings, now, runId, (release) => {
    const facts = tvReleaseFacts(release.title);
    const engineCandidate = tvCandidateOf(release, facts, {
      title: query.seriesTitle,
      season: query.season,
      episodes: query.episodes,
      absolute: query.absolute,
    });
    const extra: PolicyReason[] = [];
    const category = categoryFamilyReason(release, MEDIA_CATEGORY_ROOT.tv, "tv");
    if (category !== null) extra.push(category);
    if (!tvFactsMatchRelease(query, facts, release.title)) {
      extra.push({
        code: GATE.releaseRejected,
        severity: "reject",
        message: `release title "${release.title}" does not match ${wantedName}`,
        source: ACQUIRE_SOURCE.match,
      });
    }
    const previewQuality: ExtractedTvQuality = {
      ...(facts.source === undefined ? {} : { source: facts.source }),
      ...(facts.resolution === undefined ? {} : { resolution: facts.resolution }),
    };
    return {
      rating: policy.rate(engineCandidate),
      policyValidation: policy.validate(engineCandidate),
      extraReasons: extra,
      quality: previewQuality,
    };
  });
}

export function evaluateCandidates(
  wanted: WantedItem,
  query: WantedAcquireQuery,
  candidates: readonly SearchCandidate[],
  settings: Settings,
  now: string,
  runId: string,
): CandidateEvaluation {
  const evaluated =
    query.kind === "music"
      ? evaluateMusicCandidates(wanted, query.query, candidates, settings, now, runId)
      : query.kind === "tv"
        ? evaluateTvCandidates(wanted, query.query, candidates, settings, now, runId)
        : evaluateMovieCandidates(wanted, query.query, candidates, settings, now, runId);

  const rankedResult = assessAll(
    evaluated.map((entry) => entry.assessment),
    {
      weights: {},
      now: new Date(now),
      ...(settings.indexers.prefer_protocol === "any"
        ? {}
        : { preferredProtocol: settings.indexers.prefer_protocol }),
    },
  );
  const byAssessment = new Map(evaluated.map((entry) => [entry.assessment, entry] as const));
  const ranked = rankedResult.ranked
    .map((assessment) => byAssessment.get(assessment))
    .filter((entry): entry is EvaluatedCandidate => entry !== undefined);

  return {
    candidates: evaluated,
    ranked,
    previews: evaluated.map(candidatePreview),
  };
}
