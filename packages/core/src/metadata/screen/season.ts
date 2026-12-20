import { requireRecordField, invalidResponse } from "../types.js";
import {
  artworkOf,
  optionalCount,
  optionalProviderId,
  optionalString,
  positiveRuntime,
  requiredInteger,
} from "./payload.js";
import type { ScreenEpisode, ScreenSeason } from "./types.js";

export function mapScreenSeason(seriesId: string, payload: unknown): ScreenSeason {
  const what = "season payload";
  const record = requireRecordField(payload, what);
  const seasonNumber = requiredInteger(record, "season_number", what);
  const rawEpisodes = record.episodes;
  if (rawEpisodes !== undefined && rawEpisodes !== null && !Array.isArray(rawEpisodes)) {
    throw invalidResponse(`${what}.episodes must be an array`);
  }
  const episodes = Array.isArray(rawEpisodes)
    ? rawEpisodes.map((entry) => mapEpisode(seriesId, seasonNumber, entry))
    : undefined;
  return {
    seriesId,
    seasonNumber,
    name: optionalString(record, "name", what),
    overview: optionalString(record, "overview", what),
    airDate: optionalString(record, "air_date", what),
    episodeCount: optionalCount(record.episode_count, "episode_count", what),
    poster: artworkOf(record, "poster_path", "poster", what),
    ...(episodes === undefined ? {} : { episodes }),
  };
}

export function mapEpisode(
  seriesId: string,
  seasonNumber: number,
  payload: unknown,
): ScreenEpisode {
  const what = "episode payload";
  const record = requireRecordField(payload, what);
  const id = optionalProviderId(record, "id", what);
  return {
    seriesId,
    seasonNumber,
    episodeNumber: requiredInteger(record, "episode_number", what),
    ...(id === null ? {} : { id }),
    title: optionalString(record, "name", what),
    overview: optionalString(record, "overview", what),
    airDate: optionalString(record, "air_date", what),
    runtimeMinutes: positiveRuntime(record.runtime, `${what}.runtime`),
    still: artworkOf(record, "still_path", "still", what),
  };
}

/**
 * The season list already inside a series document. Exported for discovery,
 * which fetches the series once (with overview, genre and season list) instead
 * of asking for the same series a second time through the season route.
 */
export function mapScreenSeasonsFromPayload(
  seriesId: string,
  payload: unknown,
): ScreenSeason[] {
  const id = typeof seriesId === "string" ? seriesId.trim() : "";
  if (id === "") throw new TypeError("a series id is required");
  const record = requireRecordField(payload, "series payload");
  if (!Array.isArray(record.seasons)) {
    throw invalidResponse('series payload must contain a "seasons" array');
  }
  const seasons: unknown[] = record.seasons;
  return seasons.map((entry) => mapScreenSeason(id, entry));
}
