import type { LibraryRow } from "../../lib/types";
import { baseName } from "./CatalogTile";

export interface EpisodeFile {
  readonly file: LibraryRow;
  readonly episode: number | null;
}

export interface SeasonGroup {
  /** Null when neither the row nor its path names a season. */
  readonly season: number | null;
  readonly episodes: readonly EpisodeFile[];
  readonly bytes: number;
}

/**
 * A show is watched by season, never as one 289-row list. The season and
 * episode are already in the row's subject id (`…:s01e02`); a path of
 * `Season 01/` is the fallback for an older row that has no coordinates.
 */
export function episodeCoordinates(file: LibraryRow): { season: number | null; episode: number | null } {
  const coordinate = /:s(\d{1,3})e(\d{1,4})$/i.exec(file.subjectId);
  if (coordinate !== null) {
    return { season: Number(coordinate[1]), episode: Number(coordinate[2]) };
  }
  const fromName = /(?:^|[^a-z0-9])s(\d{1,3})[\s._-]*e(\d{1,4})(?![a-z0-9])/i.exec(baseName(file.path));
  const fromPath = /(?:^|[\\/])(?:season|series|s)[\s._-]*(\d{1,3})(?:[\\/]|$)/i.exec(file.path);
  return {
    season:
      fromName !== null
        ? Number(fromName[1])
        : fromPath === null
          ? null
          : Number(fromPath[1]),
    episode: fromName === null ? null : Number(fromName[2]),
  };
}

export function groupBySeason(files: readonly LibraryRow[]): SeasonGroup[] {
  const groups = new Map<number | null, EpisodeFile[]>();
  for (const file of files) {
    const { season, episode } = episodeCoordinates(file);
    const list = groups.get(season);
    if (list === undefined) groups.set(season, [{ file, episode }]);
    else list.push({ file, episode });
  }
  return [...groups.entries()]
    .map(([season, episodes]) => ({
      season,
      episodes: [...episodes].sort(
        (left, right) =>
          (left.episode ?? Number.MAX_SAFE_INTEGER) - (right.episode ?? Number.MAX_SAFE_INTEGER) ||
          left.file.path.localeCompare(right.file.path),
      ),
      bytes: episodes.reduce((sum, item) => sum + item.file.sizeBytes, 0),
    }))
    .sort((left, right) =>
      (left.season ?? Number.MAX_SAFE_INTEGER) - (right.season ?? Number.MAX_SAFE_INTEGER),
    );
}

export function seasonLabel(season: number | null): string {
  if (season === null) return "No season";
  return season === 0 ? "Specials" : `Season ${season}`;
}
