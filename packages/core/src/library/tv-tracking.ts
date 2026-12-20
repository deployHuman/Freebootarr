/**
 * Turning a tracked TV series' policy into season-pack wanted items.
 *
 * The policy is a standing rule, not a snapshot of when a person clicked:
 * `future` pursues aired seasons after the latest season the library already
 * owns or has covered with a wanted item; `all` also fills missing whole
 * seasons. Missing episodes inside an owned season stay out of both modes until
 * provider episode listings can say which episodes are missing.
 */

import type { ScreenEpisode, ScreenSeason } from "../metadata/screen.js";
import { TV_EPISODE_DOMAIN_ID, tvIdentify } from "../wanted/domains/tv.js";
import { WANTED_REASON, WANTED_STATE, type WantedItemInput } from "../wanted/types.js";

export type TvTrackingMode = "future" | "all";

export const TV_TRACKING_REASON = Object.freeze({
  forward: "forward tracking",
  missingSeason: "missing season",
  missingEpisode: "missing episode",
});

export interface TvTrackingSeries {
  readonly catalogKey: string;
  /** The series identity the wanted subject id is built from (`tmdb:456`). */
  readonly seriesId: string;
  readonly seriesName: string;
  readonly tracking: TvTrackingMode;
}

export interface TvTrackingInput {
  readonly series: TvTrackingSeries;
  readonly seasons: readonly ScreenSeason[];
  /** Seasons with at least one placed file. Specials are ignored by the caller. */
  readonly ownedSeasons: readonly number[];
  /** Episode numbers placed per season; a season pack is not listed here. */
  readonly ownedEpisodes?: Readonly<Record<number, readonly number[]>>;
  /** Seasons covered by a placed whole-season file. */
  readonly seasonPackSeasons?: readonly number[];
  /** Seasons that already have a wanted item in any state. */
  readonly wantedSeasons: readonly number[];
  /** Seasons that already have a wanted season-pack item. */
  readonly wantedSeasonPacks?: readonly number[];
  /** Episode numbers with a wanted item already, per season. */
  readonly wantedEpisodes?: Readonly<Record<number, readonly number[]>>;
  readonly now: string;
}

export interface TvTrackingSeasonPlan {
  readonly season: number;
  readonly reason: "forward" | "missing-season";
  readonly subjectId: string;
  readonly subjectName: string;
}

export interface TvTrackingEpisodePlan {
  readonly season: number;
  readonly episode: number;
  readonly subjectId: string;
  readonly subjectName: string;
}

export interface TvTrackingPlan {
  readonly catalogKey: string;
  readonly tracking: TvTrackingMode;
  readonly latestCoveredSeason: number | null;
  readonly latestAiredSeason: number | null;
  readonly seasons: readonly TvTrackingSeasonPlan[];
  readonly episodes: readonly TvTrackingEpisodePlan[];
  readonly items: readonly WantedItemInput[];
}

function seasonAirDate(season: ScreenSeason): string | null {
  if (season.airDate === null) return null;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(season.airDate.trim());
  return match === null ? null : (match[1] ?? null);
}

/**
 * Every season that has aired by `now`, excluding specials and empty seasons.
 *
 * A show with no air dates anywhere falls back to the seasons that report an
 * episode count; a single undated season beside dated ones is not assumed to
 * have aired.
 */
export function airedTvSeasons(seasons: readonly ScreenSeason[], now: string): number[] {
  const today = now.slice(0, 10);
  const candidates = seasons
    .filter((season) => season.seasonNumber > 0)
    .filter((season) => season.episodeCount === null || season.episodeCount > 0);
  const dated = candidates.filter((season) => seasonAirDate(season) !== null);
  const aired =
    dated.length > 0
      ? dated.filter((season) => (seasonAirDate(season) ?? "9999-12-31") <= today)
      : candidates;
  return [...new Set(aired.map((season) => season.seasonNumber))].sort(
    (left, right) => left - right,
  );
}

function positiveSeasons(values: readonly number[]): ReadonlySet<number> {
  return new Set(
    values.filter(
      (value) => Number.isSafeInteger(value) && value > 0,
    ),
  );
}

function latestOf(values: Iterable<number>): number | null {
  let latest: number | null = null;
  for (const value of values) {
    if (latest === null || value > latest) latest = value;
  }
  return latest;
}

function episodeSets(
  value: Readonly<Record<number, readonly number[]>> | undefined,
): ReadonlyMap<number, ReadonlySet<number>> {
  const result = new Map<number, Set<number>>();
  for (const [rawSeason, numbers] of Object.entries(value ?? {})) {
    const season = Number(rawSeason);
    if (!Number.isSafeInteger(season) || season <= 0) continue;
    const set = new Set<number>();
    for (const number of numbers) {
      if (Number.isSafeInteger(number) && number > 0) set.add(number);
    }
    if (set.size > 0) result.set(season, set);
  }
  return result;
}

function episodeAirDate(episode: ScreenEpisode): string | null {
  if (episode.airDate === null) return null;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(episode.airDate.trim());
  return match === null ? null : (match[1] ?? null);
}

/** Aired episode numbers from a provider season document, or null without one. */
function airedEpisodeNumbers(season: ScreenSeason, today: string): number[] | null {
  if (season.episodes === undefined) return null;
  const aired = season.episodes
    .filter((episode) => Number.isSafeInteger(episode.episodeNumber) && episode.episodeNumber > 0)
    .filter((episode) => {
      const date = episodeAirDate(episode);
      return date === null || date <= today;
    })
    .map((episode) => episode.episodeNumber);
  return [...new Set(aired)].sort((left, right) => left - right);
}

/**
 * Plan the wanted items for one series policy.
 *
 * `future` starts after the highest season already owned or wanted; with no
 * such anchor it starts at the latest aired season, matching Discover's
 * "current season and forward". `all` ignores the frontier, pursues every
 * aired season that has no placed file at all as a season pack, and diffs the
 * seasons that are already owned against the provider's aired episode list to
 * add the missing episodes individually. A whole missing season is never split
 * into episodes. Existing wanted seasons or episodes are never planned again,
 * whatever their state.
 */
export function planTvTracking(input: TvTrackingInput): TvTrackingPlan {
  const owned = positiveSeasons(input.ownedSeasons);
  const wanted = positiveSeasons(input.wantedSeasons);
  const covered = new Set<number>([...owned, ...wanted]);
  const aired = airedTvSeasons(input.seasons, input.now);
  const latestCoveredSeason = latestOf(covered);
  const latestAiredSeason = latestOf(aired);

  let eligible: number[];
  if (input.series.tracking === "future") {
    const start = latestCoveredSeason !== null ? latestCoveredSeason + 1 : latestAiredSeason;
    eligible =
      start === null
        ? []
        : aired.filter((season) => season >= start && !covered.has(season));
  } else {
    eligible = aired.filter((season) => !covered.has(season));
  }

  const seriesName = input.series.seriesName.trim() || input.series.seriesId;
  const seasons: TvTrackingSeasonPlan[] = [];
  const episodes: TvTrackingEpisodePlan[] = [];
  const items: WantedItemInput[] = [];
  for (const season of eligible) {
    const reasonKey = input.series.tracking === "future" ? "forward" : "missingSeason";
    const identity = tvIdentify({
      seriesId: input.series.seriesId,
      seriesTitle: seriesName,
      season,
    });
    seasons.push({
      season,
      reason: input.series.tracking === "future" ? "forward" : "missing-season",
      subjectId: identity.subjectId,
      subjectName: identity.subjectName,
    });
    items.push({
      domainId: TV_EPISODE_DOMAIN_ID,
      mediaType: "tv",
      subjectKind: "episode",
      subjectId: identity.subjectId,
      subjectName: identity.subjectName,
      state: WANTED_STATE.wanted,
      reason: TV_TRACKING_REASON[reasonKey],
      reasonCode:
        input.series.tracking === "future"
          ? WANTED_REASON["forward-tracking"]
          : WANTED_REASON["missing-season"],
      runId: null,
      origin: "tracking",
      at: input.now,
    });
  }

  if (input.series.tracking === "all") {
    const today = input.now.slice(0, 10);
    const seasonPacks = positiveSeasons(input.seasonPackSeasons ?? []);
    const wantedSeasonPacks = positiveSeasons(input.wantedSeasonPacks ?? []);
    const ownedEpisodes = episodeSets(input.ownedEpisodes);
    const wantedEpisodes = episodeSets(input.wantedEpisodes);
    const byNumber = new Map(input.seasons.map((season) => [season.seasonNumber, season] as const));
    for (const seasonNumber of aired) {
      // A wanted season pack covers the season; existing owned seasons only get
      // their gaps assessed when the episode list can say what is missing.
      if (wantedSeasonPacks.has(seasonNumber) || !owned.has(seasonNumber)) continue;
      if (seasonPacks.has(seasonNumber)) continue;
      const ownedInSeason = ownedEpisodes.get(seasonNumber);
      if (ownedInSeason === undefined || ownedInSeason.size === 0) continue;
      const season = byNumber.get(seasonNumber);
      if (season === undefined) continue;
      const airedEpisodes = airedEpisodeNumbers(season, today);
      if (airedEpisodes === null) continue;
      const wantedInSeason = wantedEpisodes.get(seasonNumber) ?? new Set<number>();
      for (const episode of airedEpisodes) {
        if (ownedInSeason.has(episode) || wantedInSeason.has(episode)) continue;
        const identity = tvIdentify({
          seriesId: input.series.seriesId,
          seriesTitle: seriesName,
          season: seasonNumber,
          episodes: [episode],
        });
        episodes.push({
          season: seasonNumber,
          episode,
          subjectId: identity.subjectId,
          subjectName: identity.subjectName,
        });
        items.push({
          domainId: TV_EPISODE_DOMAIN_ID,
          mediaType: "tv",
          subjectKind: "episode",
          subjectId: identity.subjectId,
          subjectName: identity.subjectName,
          state: WANTED_STATE.wanted,
          reason: TV_TRACKING_REASON.missingEpisode,
          reasonCode: WANTED_REASON["missing-episode"],
          runId: null,
          origin: "tracking",
          at: input.now,
        });
      }
    }
  }

  return {
    catalogKey: input.series.catalogKey,
    tracking: input.series.tracking,
    latestCoveredSeason,
    latestAiredSeason,
    seasons,
    episodes,
    items,
  };
}
