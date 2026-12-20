/**
 * Candidate evaluation, report shaping and attempt bookkeeping for the wanted
 * acquisition pass.
 *
 * The orchestrator (`acquire.ts`) owns the loop, the transport calls and the
 * public surface; this module turns a wanted item plus its search results into
 * ranked candidates, decisions and report rows. It never imports the
 * orchestrator, so the dependency edge stays one-way.
 */

import {
  categoryRootOf,
  type MovieSearchRequest,
  type MusicSearchRequest,
  type Release,
  type SearchRequest,
  type TvSearchRequest,
} from "../indexers/index.js";
import { infoHashOf, type SearchCandidate } from "../search/index.js";
import { createMoviePolicy } from "../engine/media/movie.js";
import { createMusicPolicy } from "../engine/media/music.js";
import { createTvPolicy } from "../engine/media/tv.js";
import type { PolicyReason, Rating, Validation } from "../engine/types.js";
import type { Gate } from "../domain.js";
import {
  acquisitionEnabled,
  mediaIndexerCategories,
  mediaQualityGateReasons,
} from "../media/index.js";
import { assessAll } from "../decide/rank.js";
import type { CandidateAssessment } from "../decide/types.js";
import {
  releaseLedgerVerdict,
  type DecisionInput,
} from "../decisions.js";
import type { Settings } from "../settings/specs.js";
import {
  insertWantedAcquireAttempt,
  selectLatestWantedAcquireAttempt,
  type WantedAcquireOutcome,
} from "../persist/wanted-acquire.js";
import { WANTED_QUALITY_BEST, type WantedItem } from "./types.js";
import { wantedReleaseIsFuture } from "./release.js";
import {
  containsTokens,
  extractMusicQuality,
  MEDIA_CATEGORY_ROOT,
  movieCandidateOf,
  movieQualityOf,
  movieReleaseYearOf,
  movieSearchQueryOf,
  musicCandidateOf,
  musicReleaseMatches,
  musicSearchQueryOf,
  releaseTokens,
  tvCandidateOf,
  tvFactsMatchRelease,
  tvReleaseFacts,
  tvSearchQueryOf,
  type ExtractedMovieQuality,
  type ExtractedTvQuality,
  type MovieWantedQuery,
  type MusicWantedQuery,
  type TvWantedQuery,
  type WantedAcquireCandidateQuality,
} from "./acquire-match.js";
import { combineValidation, qualityOfRating, ratingDecisionScore } from "./rating.js";
import {
  ACQUIRE_OUTCOME,
  type WantedAcquireCandidatePreview,
  type WantedAcquireDeps,
  type WantedAcquireItemReport,
  type WantedAcquireTotals,
} from "./acquire-types.js";

const ACQUIRE_SOURCE = Object.freeze({
  category: "wanted.acquire.category",
  match: "wanted.acquire.match",
  year: "wanted.acquire.year",
  seeders: "wanted.acquire.seeders",
  ledgerAlreadyImported: "wanted.acquire.ledger.already-imported",
  ledgerAlreadyGrabbed: "wanted.acquire.ledger.already-grabbed",
  ledgerAttemptsExhausted: "wanted.acquire.ledger.attempts-exhausted",
} as const);

const GATE_CODE = Object.freeze({
  releaseRejected: "release_rejected",
  seedersBelowMin: "seeders_below_min",
  blocklisted: "blocklisted",
  alreadyImported: "already_imported",
} as const satisfies Readonly<Record<string, Gate>>);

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

function musicSearchRequestOf(query: MusicWantedQuery, settings: Settings): MusicSearchRequest {
  const configured = mediaIndexerCategories("music", settings);
  const categories = configured.length > 0 ? [...configured] : [MEDIA_CATEGORY_ROOT.music];
  return {
    kind: "music",
    query: query.query,
    categories,
    limit: settings.acquisition.auto.search_limit,
  };
}

function movieSearchRequestOf(query: MovieWantedQuery, settings: Settings): MovieSearchRequest {
  const configured = mediaIndexerCategories("movie", settings);
  return {
    kind: "movie",
    query: query.query,
    ...(query.year === null ? {} : { year: query.year }),
    ...(query.tmdbId === undefined ? {} : { tmdbId: query.tmdbId }),
    ...(query.imdbId === undefined ? {} : { imdbId: query.imdbId }),
    ...(configured.length > 0 ? { categories: [...configured] } : {}),
    limit: settings.acquisition.auto.search_limit,
  };
}

function tvSearchRequestOf(query: TvWantedQuery, settings: Settings): TvSearchRequest {
  const configured = mediaIndexerCategories("tv", settings);
  // A TV search names one episode at most; a season pack asks by season alone
  // and the candidate matcher decides which releases cover it.
  const singleEpisode = query.episodes.length === 1 ? query.episodes[0] : undefined;
  return {
    kind: "tv",
    query: query.query,
    ...(query.season === null ? {} : { season: query.season }),
    ...(singleEpisode === undefined ? {} : { episode: singleEpisode }),
    ...(query.absolute === null ? {} : { absolute: query.absolute }),
    ...(configured.length > 0 ? { categories: [...configured] } : {}),
    limit: settings.acquisition.auto.search_limit,
  };
}

function categoryFamilyReason(
  release: Release,
  root: number,
  family: string,
): PolicyReason | null {
  if (release.categories.some((id) => categoryRootOf(id) === root)) return null;
  return {
    code: GATE_CODE.releaseRejected,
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
      evaluated.validation.outcome === "approved"
        ? "approved"
        : evaluated.validation.outcome === "deferred"
          ? "deferred"
          : "rejected",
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

export type WantedAcquireQuery =
  | { readonly kind: "music"; readonly query: MusicWantedQuery }
  | { readonly kind: "movie"; readonly query: MovieWantedQuery }
  | { readonly kind: "tv"; readonly query: TvWantedQuery };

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
      code: GATE_CODE.seedersBelowMin,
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
      verdict.status === "already_imported" ? GATE_CODE.alreadyImported : GATE_CODE.blocklisted;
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
      outcome: "rejected",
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
    action: "grab",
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
        code: GATE_CODE.releaseRejected,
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
        code: GATE_CODE.releaseRejected,
        severity: "reject",
        message: `release title "${release.title}" does not match ${wantedName}`,
        source: ACQUIRE_SOURCE.match,
      });
    } else if (query.year !== null && releaseYear !== null && releaseYear !== query.year) {
      extra.push({
        code: GATE_CODE.releaseRejected,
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
        code: GATE_CODE.releaseRejected,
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

export function zeroTotals(): WantedAcquireTotals {
  return { processed: 0, grabbed: 0, previewed: 0, noMatch: 0, refused: 0, errors: 0, skipped: 0 };
}

export function summarize(items: readonly WantedAcquireItemReport[]): WantedAcquireTotals {
  let processed = 0;
  let grabbed = 0;
  let previewed = 0;
  let noMatch = 0;
  let refused = 0;
  let errors = 0;
  let skipped = 0;
  for (const item of items) {
    if (item.outcome === ACQUIRE_OUTCOME.grabbed) grabbed += 1;
    else if (item.outcome === ACQUIRE_OUTCOME.preview) previewed += 1;
    else if (item.outcome === ACQUIRE_OUTCOME.noMatch) noMatch += 1;
    else if (item.outcome === ACQUIRE_OUTCOME.refused) refused += 1;
    else if (item.outcome === ACQUIRE_OUTCOME.error) errors += 1;
    else skipped += 1;
    if (item.outcome !== ACQUIRE_OUTCOME.skipped) processed += 1;
  }
  return { processed, grabbed, previewed, noMatch, refused, errors, skipped };
}

export function failedReport(
  wanted: WantedItem,
  outcome: WantedAcquireItemReport["outcome"],
  reason: string,
  extra: Partial<WantedAcquireItemReport> = {},
): WantedAcquireItemReport {
  return {
    wantedId: wanted.id,
    subjectId: wanted.subjectId,
    subjectName: wanted.subjectName,
    mediaType: wanted.mediaType,
    outcome,
    reason,
    considered: 0,
    approved: 0,
    rejected: 0,
    deferred: 0,
    decisionId: null,
    grabId: null,
    release: null,
    selected: null,
    candidates: [],
    ...extra,
  };
}

export function reportFromEvaluation(
  wanted: WantedItem,
  evaluation: CandidateEvaluation,
  outcome: WantedAcquireItemReport["outcome"],
  reason: string | null,
  extra: Partial<WantedAcquireItemReport> = {},
): WantedAcquireItemReport {
  const approved = evaluation.candidates.filter(
    (entry) => entry.validation.outcome === "approved",
  ).length;
  const rejected = evaluation.candidates.filter(
    (entry) => entry.validation.outcome === "rejected",
  ).length;
  const deferred = evaluation.candidates.filter(
    (entry) => entry.validation.outcome === "deferred",
  ).length;
  return {
    wantedId: wanted.id,
    subjectId: wanted.subjectId,
    subjectName: wanted.subjectName,
    mediaType: wanted.mediaType,
    outcome,
    reason,
    considered: evaluation.candidates.length,
    approved,
    rejected,
    deferred,
    decisionId: null,
    grabId: null,
    release: null,
    selected: null,
    candidates: evaluation.previews,
    ...extra,
  };
}

export function cooldownActive(
  wantedIdValue: string,
  settings: Settings,
  nowIso: string,
  force: boolean,
): boolean {
  if (force) return false;
  const hours = settings.acquisition.auto.retry_after_hours;
  if (hours <= 0) return false;
  const latest = selectLatestWantedAcquireAttempt(wantedIdValue);
  if (latest === null) return false;
  if (latest.outcome === ACQUIRE_OUTCOME.skipped || latest.outcome === ACQUIRE_OUTCOME.grabbed) {
    return false;
  }
  const latestMs = Date.parse(latest.at);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(latestMs) || !Number.isFinite(nowMs)) return false;
  return nowMs - latestMs < hours * 3_600_000;
}

export function wantedAcquireQueryOf(wanted: WantedItem): WantedAcquireQuery | null {
  if (wanted.mediaType === "music") {
    const query = musicSearchQueryOf(wanted.subjectName);
    return query === null ? null : { kind: "music", query };
  }
  if (wanted.mediaType === "movie") {
    const query = movieSearchQueryOf(wanted.subjectName, wanted.subjectId);
    return query === null ? null : { kind: "movie", query };
  }
  if (wanted.mediaType === "tv") {
    const query = tvSearchQueryOf(wanted.subjectName, wanted.subjectId);
    return query === null ? null : { kind: "tv", query };
  }
  return null;
}

export function wantedAcquireSearchRequestOf(
  query: WantedAcquireQuery,
  settings: Settings,
): SearchRequest {
  return query.kind === "music"
    ? musicSearchRequestOf(query.query, settings)
    : query.kind === "tv"
      ? tvSearchRequestOf(query.query, settings)
      : movieSearchRequestOf(query.query, settings);
}

/**
 * A TV search that names the season or episode in the free-text term.
 *
 * Some trackers ignore Torznab's `season`/`ep` parameters and answer the
 * series title alone with their recent feed, so an older season pack never
 * appears in the result window. The marker in `q` reaches the tracker's text
 * index; the matcher still decides what the release covers.
 */
export function wantedAcquireTextFallbackRequestOf(
  query: WantedAcquireQuery,
  settings: Settings,
): SearchRequest | null {
  if (query.kind !== "tv") return null;
  const tv = query.query;
  if (tv.season === null || tv.episodes.length > 1) return null;
  const marker =
    tv.episodes.length === 1
      ? `S${tv.season}E${String(tv.episodes[0]).padStart(2, "0")}`
      : `S${tv.season}`;
  const base = tvSearchRequestOf(tv, settings);
  const text = `${tv.seriesTitle} ${marker}`.trim();
  if (text.toLowerCase() === (base.query ?? "").toLowerCase()) return null;
  return { ...base, query: text };
}

export function selectTargets(deps: WantedAcquireDeps, settings: Settings): WantedItem[] {
  if (deps.wantedIds !== undefined) {
    return deps.wantedIds
      .map((id) => deps.store.get(id))
      .filter((item): item is WantedItem => item !== null);
  }
  return deps.store
    .list({ state: "wanted" })
    .filter(
      (item) =>
        acquisitionEnabled(item.mediaType, settings) &&
        !wantedReleaseIsFuture(item.releaseDate, deps.now),
    )
    .sort(
      (left, right) =>
        left.updatedAt.localeCompare(right.updatedAt) || left.id.localeCompare(right.id),
    );
}

interface AttemptJournalExtra {
  readonly decisionId?: number | null;
  readonly grabId?: string | null;
  readonly releaseIdentity?: string | null;
  readonly detail?: string | null;
}

export function journalAttempt(
  wanted: WantedItem,
  at: string,
  runId: string,
  outcome: WantedAcquireOutcome,
  extra: AttemptJournalExtra = {},
): void {
  insertWantedAcquireAttempt({
    wantedId: wanted.id,
    subjectId: wanted.subjectId,
    mediaType: wanted.mediaType,
    at,
    outcome,
    ...extra,
    runId,
  });
}
