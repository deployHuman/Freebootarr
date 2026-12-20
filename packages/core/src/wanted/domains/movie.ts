/**
 * `movie.feature` — a domain before its source.
 *
 * There is no movie discovery source yet: it arrives with the metadata
 * provider. The domain is still registrable and runnable, and a run with no
 * sources reports exactly that. Without a provider id the subject id falls back
 * to the title and year, which is stable enough for a manual wanted item and
 * honest about being provider-less.
 *
 * Quality is deliberately absent here. A discovery candidate is a feature, not
 * a encode; the movie quality ladder is used when acquiring one.
 */

import { OUTCOME } from "../../domain.js";
import { MediaPolicy } from "../../engine/registry.js";
import type { Validation } from "../../engine/types.js";
import { asciiSlug } from "../../text/index.js";
import type { CandidateSource, OwnershipOracle, WantedDomain } from "../types.js";
import { fieldScorer, recencyScorer, unrankedRater } from "../scorers.js";
import { trimmedText } from "../../text/values.js";

export interface MovieFeatureCandidate {
  /** Provider id when one exists; otherwise title+year is the fallback identity. */
  readonly subjectId?: string;
  /** Provider prefix and id for a source that keeps them apart (tmdb/tvdb/imdb). */
  readonly provider?: string | undefined;
  readonly providerId?: string | undefined;
  readonly title: string;
  readonly year?: number;
  readonly released?: string;
  readonly relevance?: number;
}

export function moviePolicy(context: { now: string; lookbackDays: number }): MediaPolicy<MovieFeatureCandidate> {
  return new MediaPolicy<MovieFeatureCandidate>("movie")
    .registerRater(unrankedRater("wanted.movie"))
    .registerScorer(fieldScorer("relevance", (candidate) => candidate.relevance))
    .registerScorer(
      recencyScorer((candidate) => candidate.released, context.now, context.lookbackDays),
    );
}

export function movieIdentify(candidate: MovieFeatureCandidate): { subjectId: string; subjectName: string } {
  const title = trimmedText(candidate.title);
  if (title.length === 0) throw new TypeError("movie candidate has no title");
  const explicit = trimmedText(candidate.subjectId);
  const provider = trimmedText(candidate.provider);
  const providerId = trimmedText(candidate.providerId);
  const composed =
    explicit.length > 0
      ? explicit
      : provider.length > 0 && providerId.length > 0
        ? `${provider}:${providerId}`
        : "";
  const year = typeof candidate.year === "number" && Number.isFinite(candidate.year)
    ? Math.trunc(candidate.year)
    : null;
  const name = year === null ? title : `${title} (${year})`;
  const fallback = asciiSlug(year === null ? title : `${title}-${year}`);
  return { subjectId: composed.length > 0 ? composed : fallback, subjectName: name };
}

export function moviePromoteWhen(_candidate: MovieFeatureCandidate, validation: Validation): boolean {
  return validation.outcome === OUTCOME.approved;
}

/** The wanted domain id for feature films. */
export const MOVIE_FEATURE_DOMAIN_ID = "movie.feature";

export interface MovieDomainOptions {
  readonly sources?: readonly CandidateSource<MovieFeatureCandidate>[];
  readonly ownership?: OwnershipOracle<MovieFeatureCandidate>;
}

export function createMovieDomain(options: MovieDomainOptions = {}): WantedDomain<MovieFeatureCandidate> {
  return {
    id: MOVIE_FEATURE_DOMAIN_ID,
    mediaType: "movie",
    subjectKind: "movie",
    label: "Movies",
    description:
      "Feature films proposed by a metadata provider. The film is the unit; editions and encodes are acquisition concerns.",
    unit: "film",
    sources: [...(options.sources ?? [])],
    ...(options.ownership === undefined ? {} : { ownership: options.ownership }),
    promoteWhen: moviePromoteWhen,
    require: { fields: ["title"] },
    identify: movieIdentify,
    createPolicy: moviePolicy,
  };
}
