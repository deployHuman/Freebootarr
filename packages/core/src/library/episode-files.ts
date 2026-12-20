/**
 * Episode coordinates from a placed TV file path.
 *
 * The library's naming template writes `SxxEyy`, but imported trees also carry
 * season folders and common `E01` / `Episode 1` spellings. This parser is the
 * one place the writer and the metadata refresh agree on which season and
 * episode a file represents, so Plex episode NFOs and season posters are
 * planned for the same files.
 */

import path from "node:path";

export interface EpisodeFileCoordinates {
  readonly seasonNumber: number;
  readonly episodeNumber: number;
}

const SIDE_CAR_EXTENSIONS = new Set([
  "nfo",
  "json",
  "jpg",
  "jpeg",
  "png",
  "webp",
  "tbn",
  "srt",
  "sub",
  "idx",
  "ass",
  "ssa",
  "vtt",
]);

function seasonFromDirectory(segment: string): number | null {
  if (/^specials?$/i.test(segment)) return 0;
  const match = /^season[ ._-]?(\d{1,3})$/i.exec(segment);
  if (match === null) return null;
  const value = Number(match[1]);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function seasonFromPath(file: string): number | null {
  const parts = path.dirname(file).split(path.sep).reverse();
  for (const part of parts) {
    const season = seasonFromDirectory(part);
    if (season !== null) return season;
  }
  return null;
}

function episodeFromName(stem: string): number | null {
  const patterns = [
    /\bS\d{1,4}[ ._-]?E(\d{1,4})\b/i,
    /\b\d{1,2}x(\d{1,4})\b/i,
    /\bE(?:P(?:ISODE)?)?[ ._-]?(\d{1,4})\b/i,
    /\bepisode[ ._-]?(\d{1,4})\b/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(stem);
    if (match === null) continue;
    const value = Number(match[1]);
    if (Number.isSafeInteger(value) && value > 0) return value;
  }
  return null;
}

/** Coordinates for one TV video path, or null when the name carries none. */
export function episodeCoordinatesFromFile(file: string): EpisodeFileCoordinates | null {
  const extension = path.extname(file).slice(1).toLowerCase();
  if (SIDE_CAR_EXTENSIONS.has(extension)) return null;
  const stem = path.basename(file, path.extname(file));
  const sxe = /\bS(\d{1,4})[ ._-]?E(\d{1,4})\b/i.exec(stem);
  if (sxe !== null) {
    const seasonNumber = Number(sxe[1]);
    const episodeNumber = Number(sxe[2]);
    if (
      Number.isSafeInteger(seasonNumber) &&
      seasonNumber >= 0 &&
      Number.isSafeInteger(episodeNumber) &&
      episodeNumber > 0
    ) {
      return { seasonNumber, episodeNumber };
    }
  }
  const seasonNumber = seasonFromPath(file);
  const episodeNumber = episodeFromName(stem);
  if (seasonNumber === null || episodeNumber === null) return null;
  return { seasonNumber, episodeNumber };
}

/** Every season held for a group of TV files, including specials as season 0. */
export function seasonNumbersFromFiles(files: readonly string[]): Set<number> {
  const seasons = new Set<number>();
  for (const file of files) {
    const coordinates = episodeCoordinatesFromFile(file);
    if (coordinates !== null) {
      seasons.add(coordinates.seasonNumber);
      continue;
    }
    for (const part of path.dirname(file).split(path.sep)) {
      const season = seasonFromDirectory(part);
      if (season !== null) seasons.add(season);
    }
  }
  return seasons;
}
