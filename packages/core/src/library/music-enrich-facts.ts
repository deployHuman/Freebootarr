/**
 * The path, folder and tag facts one music album's files contribute.
 *
 * These helpers read names and folders, never a file or a provider: they turn
 * file paths and embedded tags into a track match and an album query.
 * `music-enrich.ts` owns the enrichment pass that uses them.
 */

import path from "node:path";

import type {
  MusicAlbumQuery,
  MusicBrainzReleaseMetadata,
  MusicFileTagFacts,
} from "./music-metadata.js";

export const AUDIO_EXTENSIONS = new Set([
  ".mp3",
  ".flac",
  ".m4a",
  ".mp4",
  ".ogg",
  ".opus",
  ".wav",
  ".aiff",
  ".aif",
  ".ape",
  ".wv",
]);

export function numericTag(value: string | undefined): number | null {
  if (value === undefined) return null;
  const match = /\d+/.exec(value);
  if (match === null) return null;
  const parsed = Number(match[0]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function discFromPath(filePath: string): number | null {
  const parent = path.basename(path.dirname(filePath));
  const match = /^(?:cd|disc)[\s_-]*(\d+)$/i.exec(parent);
  return match?.[1] === undefined ? null : Number(match[1]);
}

export function titleFromFilename(filePath: string): string | null {
  const base = path.basename(filePath, path.extname(filePath));
  const stripped = base.replace(/^(?:(?:cd|disc)[\s_-]*\d+[\s_-]*)?(?:\d{1,3}[\s._-]+)+/i, "").trim();
  return stripped.length > 0 ? stripped : null;
}

export function trackFromFilename(filePath: string): number | null {
  const base = path.basename(filePath, path.extname(filePath));
  const match = /^(?:(?:cd|disc)[\s_-]*\d+[\s_-]*)?(\d{1,3})[\s._-]+/i.exec(base);
  return match?.[1] === undefined ? null : numericTag(match[1]);
}

export function isAudioFile(filePath: string): boolean {
  return AUDIO_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

export function mostCommon(values: readonly (string | null)[]): string | null {
  const counts = new Map<string, { value: string; count: number }>();
  for (const value of values) {
    if (value === null || value.trim().length === 0) continue;
    const key = value.trim().toLowerCase();
    const existing = counts.get(key);
    if (existing === undefined) counts.set(key, { value: value.trim(), count: 1 });
    else existing.count += 1;
  }
  const sorted = [...counts.values()].sort(
    (left, right) => right.count - left.count || left.value.localeCompare(right.value),
  );
  return sorted[0]?.value ?? null;
}

export function commonDirectory(files: readonly string[]): string {
  if (files.length === 0) return "";
  const directories = files.map((file) => path.dirname(path.resolve(file)));
  const split = directories.map((directory) => directory.split(path.sep));
  const first = split[0] as string[];
  let length = first.length;
  for (let index = 1; index < split.length; index += 1) {
    const parts = split[index] as string[];
    let shared = 0;
    while (shared < length && shared < parts.length && parts[shared] === first[shared]) shared += 1;
    length = shared;
  }
  const joined = first.slice(0, length).join(path.sep);
  return joined.length === 0 ? path.sep : joined;
}

const DISC_FOLDER = /^(?:cd|disc)[\s_-]*\d+$/i;

/**
 * The single folder sidecars belong in, or null when the files span more than
 * one album folder. A CD/Disc subfolder under one album folder is allowed;
 * two arbitrary folders that happen to share an artist directory are not —
 * writing album.nfo there would place it in the artist directory.
 */
export function albumDirectoryOf(files: readonly string[]): {
  readonly directory: string | null;
  readonly common: string | null;
} {
  if (files.length === 0) return { directory: null, common: null };
  const common = commonDirectory(files);
  const candidate = DISC_FOLDER.test(path.basename(common)) ? path.dirname(common) : common;
  const fits = files.every((file) => {
    const relative = path.relative(candidate, path.dirname(path.resolve(file)));
    if (relative === "" || relative === ".") return true;
    if (relative.startsWith("..") || path.isAbsolute(relative)) return false;
    return !relative.includes(path.sep) && DISC_FOLDER.test(relative);
  });
  return { directory: fits ? candidate : null, common };
}

export function albumFactsFromPaths(files: readonly string[]): {
  readonly album: string | null;
  readonly artist: string | null;
  readonly year: number | null;
} {
  if (files.length === 0) return { album: null, artist: null, year: null };
  const { directory } = albumDirectoryOf(files);
  if (directory === null) return { album: null, artist: null, year: null };
  const folder = path.basename(directory);
  const yearMatch = /\((\d{4})\)/.exec(folder);
  const year = yearMatch?.[1] === undefined ? null : Number(yearMatch[1]);
  const album = folder
    .replace(/\s*\(\d{4}\)\s*$/, "")
    .replace(/\s+\[[^\]]*\]\s*$/, "")
    .trim();
  const parent = path.dirname(directory);
  const artist = path.basename(parent);
  return {
    album: album.length > 0 ? album : null,
    artist: artist.length > 0 && artist !== path.sep ? artist : null,
    year,
  };
}

export function queryFromFiles(files: readonly MusicFileTagFacts[]): MusicAlbumQuery {
  const pathFacts = albumFactsFromPaths(files.map((file) => file.path));
  const dateYear = files
    .map((file) => (file.date === null ? null : /^(\d{4})/.exec(file.date)?.[1]))
    .filter((year): year is string => year !== undefined && year !== null)
    .map(Number)
    .find((year) => Number.isInteger(year));
  return {
    artist: mostCommon(files.map((file) => file.albumArtist ?? file.artist)) ?? pathFacts.artist,
    album: mostCommon(files.map((file) => file.album)) ?? pathFacts.album,
    year: dateYear ?? pathFacts.year,
    trackCount: files.length,
  };
}

export function fold(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function tracklistsEquivalent(
  left: MusicBrainzReleaseMetadata,
  right: MusicBrainzReleaseMetadata,
  toleranceMs: number,
): boolean {
  if (left.trackCount !== right.trackCount || left.discCount !== right.discCount) return false;
  if (left.tracks.length !== right.tracks.length) return false;
  for (let index = 0; index < left.tracks.length; index += 1) {
    const a = left.tracks[index] as MusicBrainzReleaseMetadata["tracks"][number];
    const b = right.tracks[index] as MusicBrainzReleaseMetadata["tracks"][number];
    if (a.disc !== b.disc || a.track !== b.track) return false;
    if (fold(a.title) !== fold(b.title)) return false;
    if (
      a.lengthMs !== null &&
      b.lengthMs !== null &&
      Math.abs(a.lengthMs - b.lengthMs) > toleranceMs
    ) {
      return false;
    }
  }
  return true;
}
