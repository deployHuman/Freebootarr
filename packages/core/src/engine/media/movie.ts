/**
 * Movies: quality is source × resolution; the edition is an attribute.
 *
 * An edition is not a rung on the ladder. Two releases at the same quality
 * differ by edition through a scorer, which is what lets "Directors Cut" beat
 * "Theatrical" without pretending one is a better encode than the other.
 */

import { RELEASE_RESOLUTIONS } from "../../domain.js";
import { MediaPolicy } from "../registry.js";
import { createQualityRater, qualityKnownValidator } from "../quality.js";
import type { LadderStep } from "../types.js";

export const MOVIE_SOURCES = ["dvd", "web", "hdtv", "bluray", "remux"] as const;
export type MovieSource = (typeof MOVIE_SOURCES)[number];

export const MOVIE_RESOLUTIONS = RELEASE_RESOLUTIONS;
export type MovieResolution = (typeof MOVIE_RESOLUTIONS)[number];

export interface MovieCandidate {
  readonly title: string;
  /** A tiebreaker for subject binding, never part of quality. */
  readonly year?: number;
  readonly source?: MovieSource;
  readonly resolution?: MovieResolution;
  readonly edition?: string;
  readonly releaseGroup?: string;
  readonly sizeBytes?: number;
  readonly runtimeMinutes?: number;
  readonly seeders?: number;
}

/** Worst first. Deliberately a separate list from TV: the orders may diverge. */
export const MOVIE_QUALITY_LADDER = [
  { id: "dvd-480p", label: "DVD 480p" },
  { id: "dvd-576p", label: "DVD 576p" },
  { id: "web-480p", label: "WEB 480p" },
  { id: "web-576p", label: "WEB 576p" },
  { id: "hdtv-720p", label: "HDTV 720p" },
  { id: "web-720p", label: "WEB 720p" },
  { id: "bluray-720p", label: "Blu-ray 720p" },
  { id: "hdtv-1080p", label: "HDTV 1080p" },
  { id: "web-1080p", label: "WEB 1080p" },
  { id: "bluray-1080p", label: "Blu-ray 1080p" },
  { id: "remux-1080p", label: "Remux 1080p" },
  { id: "web-2160p", label: "WEB 2160p" },
  { id: "bluray-2160p", label: "Blu-ray 2160p" },
  { id: "remux-2160p", label: "Remux 2160p" },
] as const satisfies readonly LadderStep[];

export function placeMovie(candidate: MovieCandidate): string | null {
  if (candidate.source === undefined || candidate.resolution === undefined) return null;

  const key = `${candidate.source}-${candidate.resolution}`;
  return MOVIE_QUALITY_LADDER.some((step) => step.id === key) ? key : null;
}

export function createMoviePolicy(): MediaPolicy<MovieCandidate> {
  return new MediaPolicy<MovieCandidate>("movie")
    .registerRater(
      createQualityRater({
        id: "movie.quality",
        ladder: MOVIE_QUALITY_LADDER,
        place: placeMovie,
      }),
    )
    .registerValidator(
      qualityKnownValidator({ id: "movie.quality-known", place: placeMovie }),
    );
}
