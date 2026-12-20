/**
 * The TV episode model: one identity parser, one inventory.
 *
 * A TV library row is evidence for a file, and its subject id carries the
 * episode coordinates: `<seriesKey>:s01e02`, `<seriesKey>:s01e01,2`,
 * `<seriesKey>:s01` for a whole-season pack, or `<seriesKey>:absolute-12`.
 * This module turns those ids into first-class episode records so the catalog,
 * the scan, the compatibility surface and the wanted engine all read the same
 * grammar instead of each carrying a private copy.
 */

import type { TvNameFacts } from "./name-facts.js";
import type { LibraryEntry } from "./types.js";

export interface ParsedTvSubject {
  /** The series identity, without the episode coordinates. */
  readonly seriesKey: string;
  readonly seasonNumber: number | null;
  readonly episodes: readonly number[];
  readonly absolute: number | null;
  readonly absoluteRange: readonly [number, number] | null;
  /** A whole-season marker with no episode numbers: `series:s01`. */
  readonly seasonPack: boolean;
}

const TV_SUBJECT =
  /^(.*):(?:s(\d{1,4})(?:e(\d+(?:,\d+)*))?|absolute-(\d+)(?:-(\d+))?)$/i;

function uniquePositive(values: readonly number[]): number[] {
  return [...new Set(values.filter((value) => Number.isSafeInteger(value) && value > 0))].sort(
    (left, right) => left - right,
  );
}

/**
 * Split a TV subject id into its series identity and its episode coordinates.
 * Returns null when the subject carries no coordinates; a caller that only
 * needs the series key uses `tvSeriesKeyOf`, which falls back to the whole id.
 */
export function parseTvSubjectId(subjectId: string): ParsedTvSubject | null {
  const match = TV_SUBJECT.exec(subjectId.trim());
  if (match === null) return null;
  const seriesKey = (match[1] ?? "").trim();
  if (seriesKey.length === 0) return null;
  const seasonNumber = match[2] === undefined ? null : Number(match[2]);
  const absolute = match[4] === undefined ? null : Number(match[4]);
  const absoluteEnd = match[5] === undefined ? null : Number(match[5]);
  const episodes =
    match[3] === undefined
      ? []
      : uniquePositive(match[3].split(",").map((part) => Number(part)));
  return {
    seriesKey,
    seasonNumber: Number.isSafeInteger(seasonNumber) && seasonNumber !== null ? seasonNumber : null,
    episodes,
    absolute: Number.isSafeInteger(absolute) && absolute !== null ? absolute : null,
    absoluteRange:
      absolute !== null &&
      absoluteEnd !== null &&
      Number.isSafeInteger(absoluteEnd) &&
      absoluteEnd > absolute
        ? [absolute, absoluteEnd]
        : null,
    seasonPack:
      seasonNumber !== null &&
      episodes.length === 0 &&
      absolute === null,
  };
}

/**
 * The series title a wanted subject name carries, with the coordinates
 * `tvIdentify` appends (`Show S01`, `Show S01E02`, `Show #12`) removed.
 *
 * The wanted item's display name is built from the series title plus the
 * episode coordinates; a naming template needs the title alone, or a folder
 * would be called `Show S01`.
 */
export function tvSeriesTitleFromSubjectName(subjectName: string): string {
  const trimmed = subjectName.trim();
  if (trimmed.length === 0) return "";
  const stripped = trimmed
    .replace(/\s+(?:S\d{1,4}(?:E\d+(?:[-,]\d+)*)?|#\d+)\s*$/i, "")
    .trim();
  return stripped.length > 0 ? stripped : trimmed;
}

/** The series key an episode subject id carries; a bare id is its own key. */
export function tvSeriesKeyOf(subjectId: string): string {
  const trimmed = subjectId.trim();
  return parseTvSubjectId(trimmed)?.seriesKey ?? trimmed;
}

/** Canonical coordinates suffix for one subject. */
export function tvCoordinatesFromFacts(
  facts: Pick<TvNameFacts, "season" | "episode" | "episodes" | "absolute" | "absoluteRange" | "seasonPack">,
): string | null {
  if (facts.absoluteRange !== null) {
    return `absolute-${facts.absoluteRange[0]}-${facts.absoluteRange[1]}`;
  }
  if (facts.absolute !== null) return `absolute-${facts.absolute}`;
  if (facts.season === null) return null;
  if (facts.episodes.length > 0) return `s${facts.season}e${facts.episodes.join(",")}`;
  if (facts.episode !== null && facts.episode > 0) return `s${facts.season}e${facts.episode}`;
  if (facts.seasonPack) return `s${facts.season}`;
  return null;
}

/** Compose a canonical episode subject id from a series key and coordinates. */
export function tvEpisodeSubjectId(
  seriesKey: string,
  coordinates: {
    readonly season?: number | null;
    readonly episodes?: readonly number[] | null;
    readonly absolute?: number | null;
    readonly absoluteRange?: readonly [number, number] | null;
  },
): string | null {
  const key = seriesKey.trim();
  if (key.length === 0) return null;
  if (
    coordinates.absoluteRange !== undefined &&
    coordinates.absoluteRange !== null &&
    coordinates.absoluteRange[1] > coordinates.absoluteRange[0]
  ) {
    return `${key}:absolute-${coordinates.absoluteRange[0]}-${coordinates.absoluteRange[1]}`;
  }
  if (
    coordinates.absolute !== undefined &&
    coordinates.absolute !== null &&
    Number.isSafeInteger(coordinates.absolute) &&
    coordinates.absolute > 0
  ) {
    return `${key}:absolute-${coordinates.absolute}`;
  }
  if (coordinates.season === undefined || coordinates.season === null) return null;
  const episodes = uniquePositive(coordinates.episodes ?? []);
  if (episodes.length === 0) return `${key}:s${coordinates.season}`;
  return `${key}:s${coordinates.season}e${episodes.join(",")}`;
}

/** One episode in the inventory, merged across every library row that covers it. */
export interface EpisodeInventoryEntry {
  /** Canonical subject id of this episode (`series:s01e02` / `series:absolute-12`). */
  readonly subjectId: string;
  readonly seriesKey: string;
  readonly seriesName: string;
  readonly seasonNumber: number | null;
  readonly episodeNumber: number | null;
  readonly absolute: number | null;
  readonly absoluteRange: readonly [number, number] | null;
  readonly special: boolean;
  /** True for a whole-season marker with no episode numbers. */
  readonly seasonPack: boolean;
  readonly entryIds: readonly number[];
  /** Newest placement's path for the episode. */
  readonly path: string;
  readonly sizeBytes: number;
  readonly qualityLabels: readonly string[];
  readonly recordedAt: string;
}

interface MutableEpisode {
  subjectId: string;
  seriesKey: string;
  seriesName: string;
  seasonNumber: number | null;
  episodeNumber: number | null;
  absolute: number | null;
  absoluteRange: readonly [number, number] | null;
  special: boolean;
  seasonPack: boolean;
  entryIds: number[];
  path: string;
  newestEntryId: number;
  sizeBytes: number;
  qualityLabels: Set<string>;
  recordedAt: string;
}

interface EpisodeKeyParts {
  readonly seasonNumber: number | null;
  readonly episodeNumber: number | null;
  readonly absolute: number | null;
  readonly absoluteRange: readonly [number, number] | null;
  readonly special: boolean;
  readonly seasonPack: boolean;
}

function episodeKeyOf(
  seriesKey: string,
  parts: EpisodeKeyParts,
): string {
  if (parts.absoluteRange !== null) {
    return `${seriesKey}:absolute-${parts.absoluteRange[0]}-${parts.absoluteRange[1]}`;
  }
  if (parts.absolute !== null) return `${seriesKey}:absolute-${parts.absolute}`;
  if (parts.seasonNumber === null) return `${seriesKey}:episode`;
  if (parts.episodeNumber === null) return `${seriesKey}:s${parts.seasonNumber}`;
  return `${seriesKey}:s${parts.seasonNumber}e${parts.episodeNumber}`;
}

function addEpisode(
  into: Map<string, MutableEpisode>,
  entry: LibraryEntry,
  parts: EpisodeKeyParts,
): void {
  const parsed = parseTvSubjectId(entry.subjectId);
  if (parsed === null) return;
  const episodeKey = episodeKeyOf(parsed.seriesKey, parts);
  let record = into.get(episodeKey);
  if (record === undefined) {
    record = {
      subjectId: episodeKey,
      seriesKey: parsed.seriesKey,
      seriesName: entry.subjectName,
      seasonNumber: parts.seasonNumber,
      episodeNumber: parts.episodeNumber,
      absolute: parts.absolute,
      absoluteRange: parts.absoluteRange,
      special: parts.special,
      seasonPack: parts.seasonPack,
      entryIds: [],
      path: entry.path,
      newestEntryId: entry.id,
      sizeBytes: 0,
      qualityLabels: new Set(),
      recordedAt: entry.recordedAt,
    };
    into.set(episodeKey, record);
  }
  if (!record.entryIds.includes(entry.id)) {
    record.entryIds.push(entry.id);
    record.sizeBytes += entry.sizeBytes;
  }
  if (entry.id >= record.newestEntryId) {
    record.newestEntryId = entry.id;
    record.path = entry.path;
  }
  if (entry.subjectName.trim().length > 0 && entry.id >= record.newestEntryId) {
    record.seriesName = entry.subjectName;
  }
  if (entry.recordedAt < record.recordedAt) record.recordedAt = entry.recordedAt;
  if (entry.quality?.label !== undefined && entry.quality.label.trim().length > 0) {
    record.qualityLabels.add(entry.quality.label);
  }
}

/** Expand the library's TV rows into episode records, merged and sorted. */
export function episodeInventory(
  entries: readonly LibraryEntry[],
): EpisodeInventoryEntry[] {
  const episodes = new Map<string, MutableEpisode>();
  for (const entry of entries) {
    if (entry.mediaType !== "tv") continue;
    const parsed = parseTvSubjectId(entry.subjectId);
    if (parsed === null) continue;
    if (parsed.absoluteRange !== null) {
      addEpisode(episodes, entry, {
        seasonNumber: null,
        episodeNumber: null,
        absolute: parsed.absolute,
        absoluteRange: parsed.absoluteRange,
        special: false,
        seasonPack: false,
      });
      continue;
    }
    if (parsed.absolute !== null) {
      addEpisode(episodes, entry, {
        seasonNumber: null,
        episodeNumber: null,
        absolute: parsed.absolute,
        absoluteRange: null,
        special: false,
        seasonPack: false,
      });
      continue;
    }
    if (parsed.seasonNumber === null) continue;
    const list = parsed.episodes.length > 0 ? parsed.episodes : [null];
    for (const episodeNumber of list) {
      addEpisode(episodes, entry, {
        seasonNumber: parsed.seasonNumber,
        episodeNumber,
        absolute: null,
        absoluteRange: null,
        special: parsed.seasonNumber === 0 || episodeNumber === 0,
        seasonPack: episodeNumber === null,
      });
    }
  }

  return [...episodes.values()]
    .map((record): EpisodeInventoryEntry => ({ ...record, qualityLabels: [...record.qualityLabels].sort() }))
    .sort((left, right) => {
      const series = left.seriesKey.localeCompare(right.seriesKey);
      if (series !== 0) return series;
      if (left.seasonNumber !== right.seasonNumber) {
        if (left.seasonNumber === null) return 1;
        if (right.seasonNumber === null) return -1;
        return left.seasonNumber - right.seasonNumber;
      }
      if (left.episodeNumber !== right.episodeNumber) {
        if (left.episodeNumber === null) return 1;
        if (right.episodeNumber === null) return -1;
        return left.episodeNumber - right.episodeNumber;
      }
      return (left.absolute ?? 0) - (right.absolute ?? 0);
    });
}

/** Deterministic positive integer id for a compat episode resource. */
export function compatEpisodeId(seriesKey: string, episodeSubjectId: string): number {
  // FNV-1a over the canonical identity, masked into a positive 31-bit integer.
  // It is stable across restarts and independent of library row ids, so a
  // client that stored an episode id can use it after a rescan.
  let hash = 0x811c9dc5;
  const text = `${seriesKey}\u0000${episodeSubjectId}`;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return (hash & 0x7fffffff) || 1;
}

export interface EpisodeInventoryQuery {
  readonly seriesKey?: string | undefined;
  readonly seasonNumber?: number | undefined;
  readonly text?: string | undefined;
  readonly limit: number;
  readonly offset: number;
}

export interface EpisodeInventoryPage {
  readonly items: readonly EpisodeInventoryEntry[];
  readonly page: {
    readonly limit: number;
    readonly offset: number;
    readonly returned: number;
    readonly total: number;
  };
}

/** Filter and page the episode inventory with the catalog's list bounds. */
export function pageEpisodeInventory(
  entries: readonly LibraryEntry[],
  query: EpisodeInventoryQuery,
): EpisodeInventoryPage {
  const text = query.text?.trim().toLowerCase() ?? "";
  const filtered = episodeInventory(entries)
    .filter((entry) => query.seriesKey === undefined || entry.seriesKey === query.seriesKey)
    .filter(
      (entry) => query.seasonNumber === undefined || entry.seasonNumber === query.seasonNumber,
    )
    .filter(
      (entry) =>
        text.length === 0 ||
        entry.seriesName.toLowerCase().includes(text) ||
        entry.subjectId.toLowerCase().includes(text),
    );
  const offset = Math.max(0, Math.trunc(query.offset));
  const limit = Math.max(1, Math.trunc(query.limit));
  const items = filtered.slice(offset, offset + limit);
  return {
    items,
    page: { limit, offset, returned: items.length, total: filtered.length },
  };
}
