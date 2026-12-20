/**
 * TV: an episode is the unit, quality is source × resolution, and a season
 * pack is legitimate.
 *
 * Edition is deliberately absent. The reference TV model has no edition field;
 * a film has editions, an episode does not.
 */

import { GATE, RELEASE_RESOLUTIONS } from "../../domain.js";
import { MediaPolicy } from "../registry.js";
import { createQualityRater, qualityKnownValidator } from "../quality.js";
import type { LadderStep, ReasonInput, Validator } from "../types.js";

export const TV_SOURCES = ["sdtv", "dvd", "web", "hdtv", "bluray", "remux"] as const;
export type TvSource = (typeof TV_SOURCES)[number];

export const TV_RESOLUTIONS = RELEASE_RESOLUTIONS;
export type TvResolution = (typeof TV_RESOLUTIONS)[number];

export interface TvCandidate {
  readonly title: string;
  readonly source?: TvSource;
  readonly resolution?: TvResolution;
  readonly releaseGroup?: string;
  readonly year?: number;
  readonly season?: number | undefined;
  readonly episodes?: readonly number[] | undefined;
  /** Anime and other absolute numbering; mutually usable with season/episode. */
  readonly absolute?: number | undefined;
  readonly sizeBytes?: number;
  readonly runtimeMinutes?: number;
  readonly seeders?: number;
}

/** Worst first. A profile may supply a different order; this is the default. */
export const TV_QUALITY_LADDER = [
  { id: "sdtv", label: "SDTV" },
  { id: "dvd-480p", label: "DVD 480p" },
  { id: "web-480p", label: "WEB 480p" },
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

export function placeTv(candidate: TvCandidate): string | null {
  if (candidate.source === "sdtv") return "sdtv";
  if (candidate.source === undefined || candidate.resolution === undefined) return null;

  const key = `${candidate.source}-${candidate.resolution}`;
  return TV_QUALITY_LADDER.some((step) => step.id === key) ? key : null;
}

export interface EpisodeIdentityOptions {
  id?: string;
  version?: number;
  priority?: number;
}

/**
 * A season with no episode list is a season pack and is valid. An episode list
 * without a season is not, unless an absolute number names it.
 */
export function episodeIdentityValidator(
  options: EpisodeIdentityOptions = {},
): Validator<TvCandidate> {
  return {
    id: options.id ?? "tv.episode-identity",
    version: options.version ?? 1,
    priority: options.priority,
    validate(candidate: TvCandidate): readonly ReasonInput[] {
      const absolute = candidate.absolute;
      if (typeof absolute === "number" && Number.isInteger(absolute) && absolute > 0) return [];

      const season = candidate.season;
      if (typeof season !== "number" || !Number.isInteger(season) || season < 0) {
        return [
          {
            code: GATE.identity,
            severity: "reject",
            message: "no season and no absolute episode number",
          },
        ];
      }

      const episodes = candidate.episodes;
      if (episodes !== undefined) {
        const valid =
          Array.isArray(episodes) &&
          episodes.every(
            (episode) => typeof episode === "number" && Number.isInteger(episode) && episode > 0,
          );
        if (!valid) {
          return [
            {
              code: GATE.identity,
              severity: "reject",
              message: "episode list is not a list of positive integers",
            },
          ];
        }
      }

      return [];
    },
  };
}

export function createTvPolicy(): MediaPolicy<TvCandidate> {
  return new MediaPolicy<TvCandidate>("tv")
    .registerRater(
      createQualityRater({
        id: "tv.quality",
        ladder: TV_QUALITY_LADDER,
        place: placeTv,
      }),
    )
    .registerValidator(
      qualityKnownValidator({ id: "tv.quality-known", place: placeTv }),
    )
    .registerValidator(episodeIdentityValidator());
}
