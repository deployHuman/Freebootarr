/**
 * `tv.episode` — an episode, not a series.
 *
 * The requirement only makes the candidate addressable: a series title and
 * either a season (a season pack when no episodes are listed, or an explicit
 * episode list) or an absolute number. The *validity* of those numbers stays
 * with the TV policy's `episodeIdentityValidator`, adapted below rather than
 * reimplemented. That keeps one definition of what a season pack and an anime
 * absolute number mean.
 *
 * The subject id is the series identity plus the episode coordinates, so two
 * episodes of one series are two wanted items and a season pack is one.
 */

import { OUTCOME } from "../../domain.js";
import { MediaPolicy } from "../../engine/registry.js";
import { episodeIdentityValidator } from "../../engine/media/tv.js";
import type { Validator, Validation } from "../../engine/types.js";
import { asciiSlug } from "../../text/index.js";
import type { CandidateSource, OwnershipOracle, WantedDomain } from "../types.js";
import { fieldScorer, recencyScorer, unrankedRater } from "../scorers.js";
import { fieldPresent } from "../types.js";
import { trimmedText } from "../../text/values.js";

export interface TvEpisodeCandidate {
  readonly seriesId?: string | undefined;
  readonly seriesTitle: string;
  readonly title?: string | undefined;
  readonly season?: number | undefined;
  readonly episodes?: readonly number[] | undefined;
  /** Anime and other absolute numbering. */
  readonly absolute?: number | undefined;
  readonly released?: string | undefined;
  readonly relevance?: number | undefined;
}

function episodeIdentityForDiscovery(): Validator<TvEpisodeCandidate> {
  const identity = episodeIdentityValidator();
  return {
    id: identity.id,
    version: identity.version,
    priority: identity.priority,
    validate(candidate: TvEpisodeCandidate) {
      return identity.validate({
        title: trimmedText(candidate.title) || trimmedText(candidate.seriesTitle),
        season: candidate.season,
        episodes: candidate.episodes,
        absolute: candidate.absolute,
      });
    },
  };
}

export function tvPolicy(context: { now: string; lookbackDays: number }): MediaPolicy<TvEpisodeCandidate> {
  return new MediaPolicy<TvEpisodeCandidate>("tv")
    .registerRater(unrankedRater("wanted.tv"))
    .registerScorer(fieldScorer("relevance", (candidate) => candidate.relevance))
    .registerScorer(
      recencyScorer((candidate) => candidate.released, context.now, context.lookbackDays),
    )
    .registerValidator(episodeIdentityForDiscovery());
}

function episodeCoordinates(candidate: TvEpisodeCandidate): string | null {
  if (fieldPresent(candidate.absolute)) return `absolute-${String(candidate.absolute)}`;
  if (!fieldPresent(candidate.season)) return null;
  const episodes = Array.isArray(candidate.episodes) ? candidate.episodes : [];
  if (episodes.length > 0) {
    return `s${String(candidate.season)}e${episodes.join(",")}`;
  }
  // A season with no episode list is a season pack, the normal TV release
  // shape. The policy's episodeIdentityValidator already calls it valid.
  return `s${String(candidate.season)}`;
}

export function tvIdentify(candidate: TvEpisodeCandidate): { subjectId: string; subjectName: string } {
  const seriesTitle = trimmedText(candidate.seriesTitle);
  if (seriesTitle.length === 0) throw new TypeError("tv candidate has no seriesTitle");
  const seriesKey = trimmedText(candidate.seriesId) || asciiSlug(seriesTitle);
  const coordinates = episodeCoordinates(candidate);
  if (seriesKey.length === 0 || coordinates === null) {
    throw new TypeError("tv candidate has no episode coordinates");
  }

  const name =
    coordinates.startsWith("absolute-")
      ? `${seriesTitle} #${coordinates.slice("absolute-".length)}`
      : `${seriesTitle} ${coordinates.replace("s", "S").replace("e", "E")}`;
  return { subjectId: `${seriesKey}:${coordinates}`, subjectName: name };
}

export function tvPromoteWhen(_candidate: TvEpisodeCandidate, validation: Validation): boolean {
  return validation.outcome === OUTCOME.approved;
}

/** The wanted domain id for TV episodes. */
export const TV_EPISODE_DOMAIN_ID = "tv.episode";

export interface TvDomainOptions {
  readonly sources?: readonly CandidateSource<TvEpisodeCandidate>[];
  readonly ownership?: OwnershipOracle<TvEpisodeCandidate>;
}

export function createTvDomain(options: TvDomainOptions = {}): WantedDomain<TvEpisodeCandidate> {
  return {
    id: TV_EPISODE_DOMAIN_ID,
    mediaType: "tv",
    subjectKind: "episode",
    label: "TV episodes",
    description:
      "Episodes and season packs proposed by a metadata provider. The episode is the unit; the series is context, not the wanted item.",
    unit: "episode",
    sources: [...(options.sources ?? [])],
    ...(options.ownership === undefined ? {} : { ownership: options.ownership }),
    promoteWhen: tvPromoteWhen,
    require: {
      fields: ["seriesTitle"],
      missing(candidate: TvEpisodeCandidate) {
        if (fieldPresent(candidate.absolute)) return [];
        if (fieldPresent(candidate.season)) return [];
        return ["season or absolute"];
      },
    },
    identify: tvIdentify,
    createPolicy: tvPolicy,
  };
}
