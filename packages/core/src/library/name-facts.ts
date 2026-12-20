/**
 * The facts a name and a sidecar file carry, before any network call.
 *
 * A movie's folder or file name can name its title, year and quality; an NFO
 * beside it can carry the provider id that turns a guess into a confirmation.
 * Music has no such sidecar convention, so its album shape comes from the
 * folder — `Artist/Album/01 - Title` — which is rung 3 and can only ever be
 * `possible` on its own.
 *
 * Nothing here guesses an identity from a title alone. An absent year stays
 * absent, and a name the release parser refuses is reported as a refusal reason
 * rather than a half-parsed subject.
 */

import path from "node:path";

import { parseReleaseName, type QualitySource, type QualityResolution } from "../parser/index.js";
import { displaySafe } from "../text/names.js";
import { episodeCoordinatesFromFile } from "./episode-files.js";
import { LOCAL_NFO_MAX_BYTES, readBoundedTextFile } from "./local-metadata.js";

const MOVIE_EXTENSIONS: ReadonlySet<string> = new Set([
  ".mkv",
  ".mp4",
  ".avi",
  ".ts",
  ".m4v",
  ".mov",
]);

const TRACK_NUMBER_PREFIX = /^\s*(\d{1,3})[\s._-]+(.+)$/;
const DISC_FOLDER = /^(?:disc|disk|cd)[\s._-]*(\d{1,2})$/i;

export interface MovieNameFacts {
  readonly title: string;
  readonly year: number | null;
  readonly source: QualitySource | null;
  readonly resolution: QualityResolution | null;
  readonly revision: { readonly version: number; readonly proper: boolean } | null;
  /** The parser's own 0..1 confidence; absent when it refused the name. */
  readonly confidence: number | null;
  readonly parserReason: string | null;
}

export interface MusicFolderFacts {
  readonly albumArtist: string | null;
  readonly album: string | null;
  readonly trackNumber: number | null;
  readonly title: string;
  readonly discNumber: number | null;
  readonly discCount: number | null;
  readonly compilation: boolean;
  readonly multiDisc: boolean;
}

/**
 * What an episode's own name says: which series, which coordinates, and the
 * encode facts a quality ladder needs. A show is named by the file
 * (`Show.S01E02.1080p`) or, when the file is only coordinates, by the folder it
 * sits in — both are shapes Kodi and Jellyfin produce.
 */
export interface TvNameFacts {
  readonly seriesTitle: string;
  readonly year: number | null;
  readonly season: number | null;
  readonly episode: number | null;
  /** Every episode the name states; a season pack with no count is empty. */
  readonly episodes: readonly number[];
  /** Anime and other absolute numbering; exclusive with season/episode. */
  readonly absolute: number | null;
  readonly absoluteRange: readonly [number, number] | null;
  /** A whole-season marker such as `Show.S01` with no episode numbers. */
  readonly seasonPack: boolean;
  readonly special: boolean;
  readonly source: QualitySource | null;
  readonly resolution: QualityResolution | null;
  readonly confidence: number | null;
  readonly parserReason: string | null;
}

export interface NfoFacts {
  readonly tmdbId: string | null;
  readonly imdbId: string | null;
  readonly tvdbId: string | null;
  readonly title: string | null;
  readonly year: number | null;
}

export function isMovieFile(file: string): boolean {
  return MOVIE_EXTENSIONS.has(path.extname(file).toLowerCase());
}

function parseYear(text: string | null): number | null {
  if (text === null) return null;
  const number = Number(text);
  return Number.isInteger(number) && number >= 1800 && number <= 2200 ? number : null;
}

function parseMovieText(name: string): MovieNameFacts {
  const parsed = parseReleaseName(name);
  if (parsed.ok) {
    const quality = parsed.release.quality;
    const revision = quality.revision?.value;
    return {
      title: parsed.release.title,
      year: parsed.release.year ?? null,
      source: quality.source?.value ?? null,
      resolution: quality.resolution?.value ?? null,
      revision:
        revision === undefined
          ? null
          : { version: revision.version, proper: revision.kinds.includes("proper") },
      confidence: parsed.confidence,
      parserReason: null,
    };
  }
  return {
    title: "",
    year: null,
    source: null,
    resolution: null,
    revision: null,
    confidence: null,
    parserReason: parsed.reason,
  };
}

/**
 * A movie's name facts: the file name first, then the containing folder when
 * the file name carries only technical tokens. The folder is the second read
 * because `Movie (2026)/movie.mkv` is a shape people really use.
 */
export function movieNameFacts(file: string): MovieNameFacts {
  const stem = path.basename(file, path.extname(file));
  const fromFile = parseMovieText(stem);
  if (fromFile.title.length > 0) return fromFile;
  const folder = displaySafe(path.basename(path.dirname(file)));
  if (folder.length > 0) {
    const fromFolder = parseMovieText(folder);
    if (fromFolder.title.length > 0) return fromFolder;
  }
  return fromFile;
}

/**
 * A TV episode's name facts. The parser already understands `S01E02`, `1x02`,
 * `Season 1 Episode 2` and `#12`; what it cannot know is the show's name when
 * the file is bare coordinates, so the caller passes the folder's name as a
 * fallback.
 */
export function tvNameFacts(file: string, fallbackSeries: string): TvNameFacts {
  const stem = path.basename(file, path.extname(file));
  const directory = path.dirname(file);
  const fallback = displaySafe(fallbackSeries);
  // A season folder (`Show/Season 01/Show - E02.mkv`) supplies the season the
  // file name left out; the parser already understands that context, and the
  // folder-shape reader covers the bare `E02.mkv` case.
  const parsed = parseReleaseName(
    stem,
    directory === "." || directory === "" ? {} : { directory },
  );
  const folderCoordinates = episodeCoordinatesFromFile(file);
  if (!parsed.ok) {
    return {
      seriesTitle: fallback,
      year: null,
      season: folderCoordinates?.seasonNumber ?? null,
      episode: folderCoordinates?.episodeNumber ?? null,
      episodes: folderCoordinates === null ? [] : [folderCoordinates.episodeNumber],
      absolute: null,
      absoluteRange: null,
      seasonPack: false,
      special: folderCoordinates?.seasonNumber === 0 || folderCoordinates?.episodeNumber === 0,
      source: null,
      resolution: null,
      confidence: null,
      parserReason: parsed.reason,
    };
  }
  const release = parsed.release;
  const quality = release.quality;
  const rawTitle = displaySafe(release.title);
  // A TV release name (`Show.2024.S01E01`) leaves the year in the title, unlike
  // a film's parsed year field; split it off so the folder template can use it.
  const titleYear = /\s+((?:19|20)\d{2})$/.exec(rawTitle);
  const title = titleYear === null ? rawTitle : rawTitle.slice(0, titleYear.index).trim();
  const year = release.year ?? (titleYear === null ? null : Number(titleYear[1]));
  const season = release.seasons[0] ?? folderCoordinates?.seasonNumber ?? null;
  const episode = release.episodes[0] ?? folderCoordinates?.episodeNumber ?? null;
  const episodes =
    release.episodes.length > 0
      ? [...release.episodes]
      : folderCoordinates === null
        ? []
        : [folderCoordinates.episodeNumber];
  return {
    seriesTitle: title.length > 0 ? title : fallback,
    year,
    season,
    episode,
    episodes,
    absolute: release.absolute ?? null,
    absoluteRange: release.absoluteRange ?? null,
    seasonPack: release.flags.seasonPack,
    special: release.flags.special,
    source: quality.source?.value ?? null,
    resolution: quality.resolution?.value ?? null,
    confidence: parsed.confidence,
    parserReason: null,
  };
}

export function discFolderNumber(name: string): number | null {
  const match = DISC_FOLDER.exec(name);
  if (match === null) return null;
  const number = Number(match[1]);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function trackTitleFromName(stem: string): string {
  const match = TRACK_NUMBER_PREFIX.exec(stem);
  return displaySafe(match === null ? stem : (match[2] ?? stem));
}

/**
 * The folder facts that make `Artist/Album/01 - Title` possible.
 *
 * `file` is an absolute path inside `root`. The album folder is the file's
 * parent unless that parent is a disc folder, in which case the album is one
 * level up. The artist is the album's parent when there is one; both values are
 * display text, never identity.
 */
export function musicFolderFacts(
  file: string,
  root: string,
  tags: Readonly<Record<string, string>>,
): MusicFolderFacts {
  const relative = path.relative(root, file);
  const segments = relative.split(path.sep).filter((segment) => segment.length > 0);
  const parentIndex = segments.length - 2;
  const parent = parentIndex >= 0 ? (segments[parentIndex] ?? "") : "";
  const discFromFolder = parentIndex >= 0 ? discFolderNumber(parent) : null;
  const albumIndex = discFromFolder === null ? parentIndex : parentIndex - 1;
  const album = albumIndex >= 0 ? (segments[albumIndex] ?? "") : "";
  const artistIndex = albumIndex - 1;
  const artistFromFolder = artistIndex >= 0 ? (segments[artistIndex] ?? "") : "";

  const albumArtist = tags.ALBUMARTIST ?? (artistFromFolder.length > 0 ? artistFromFolder : null);
  const discNumber =
    parseNumber(tags.DISCNUMBER) ?? discFromFolder ?? null;
  const trackNumber =
    parseNumber(tags.TRACKNUMBER) ??
    (() => {
      const match = TRACK_NUMBER_PREFIX.exec(path.basename(file, path.extname(file)));
      const value = match === null ? null : Number(match[1]);
      return Number.isInteger(value) && value !== null ? value : null;
    })();
  const title = displaySafe(tags.TITLE ?? trackTitleFromName(path.basename(file, path.extname(file))));
  const discCount =
    parseNumber(tags.DISCTOTAL) ?? parseNumber(tags.DISCNUMBER?.split("/")[1]);
  const albumArtistName = displaySafe(albumArtist ?? album);
  const compilation =
    tags.COMPILATION === "1" ||
    tags.COMPILATION?.toLowerCase() === "true" ||
    tags.RELEASETYPE?.toLowerCase().includes("compilation") === true ||
    albumArtistName.toLowerCase() === "various artists";

  return {
    albumArtist: albumArtist === null ? null : displaySafe(albumArtist),
    album: album.length === 0 ? null : displaySafe(tags.ALBUM ?? album),
    trackNumber,
    title: title.length === 0 ? displaySafe(path.basename(file, path.extname(file))) : title,
    discNumber,
    discCount,
    compilation,
    multiDisc: discFromFolder !== null || (discNumber !== null && discNumber > 1) || (discCount !== null && discCount > 1),
  };
}

function parseNumber(value: string | undefined): number | null {
  if (value === undefined) return null;
  const number = Number(value.split("/")[0]?.trim());
  return Number.isInteger(number) && number >= 0 ? number : null;
}

/** Provider ids Jellyfin, Plex, Radarr and friends accept in a name. */
export function tmdbIdFromName(name: string): string | null {
  const patterns = [
    /\{tmdb[-=](\d+)\}/i,
    /\[tmdb[-=]?(\d+)\]/i,
    /\btmdb(?:id)?[-=](\d+)\b/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(name);
    if (match?.[1] !== undefined) return match[1];
  }
  return null;
}

function xmlField(text: string, name: string): string | null {
  const match = new RegExp(`<${name}>\\s*([^<]+?)\\s*</${name}>`, "i").exec(text);
  return match?.[1]?.trim() ?? null;
}

function uniqueId(text: string, type: string): string | null {
  const pattern = new RegExp(
    `<uniqueid[^>]*type=["']${type}["'][^>]*>\\s*([^<]+?)\\s*</uniqueid>`,
    "i",
  );
  const match = pattern.exec(text);
  return match?.[1]?.trim() ?? null;
}

function parseNfoText(text: string): NfoFacts {
  const yearText = xmlField(text, "year") ?? xmlField(text, "premiered")?.slice(0, 4) ?? null;
  return {
    tmdbId: xmlField(text, "tmdbid") ?? uniqueId(text, "tmdb"),
    imdbId: xmlField(text, "imdbid") ?? uniqueId(text, "imdb"),
    tvdbId: xmlField(text, "tvdbid") ?? uniqueId(text, "tvdb"),
    title: xmlField(text, "title") ?? xmlField(text, "originaltitle"),
    year: parseYear(yearText),
  };
}

/** Why an NFO was not read. Absence is not a refusal and is never reported. */
export interface NfoRefusal {
  readonly path: string;
  readonly reason: "not-a-regular-file" | "over-cap" | "grew-while-reading" | "unreadable";
  /** The bytes seen, when the refusal is about size. */
  readonly bytes?: number;
  /** The bound that was exceeded, when one was. */
  readonly cap?: number;
}

/**
 * One candidate NFO as text, or null when it may not be read.
 *
 * A sidecar name is not a size promise: `.nfo` is an ordinary extension, so a
 * scan at `library.read_concurrency` would otherwise read whatever a placed
 * file happens to be — all of it, into the heap. The cap is the one
 * `local-metadata.ts` already applies to the same file, imported so the two
 * readers cannot disagree; `O_NOFOLLOW` plus the descriptor's own `isFile()`
 * keeps a symlink or a FIFO from turning "read the sidecar" into "wait for
 * ever" or "leave the library".
 *
 * A refusal is reported through `onRefusal` so a scan can record that the
 * sidecar exists and why it was not evidence. A missing file is not a refusal.
 */
async function readNfoText(
  candidate: string,
  onRefusal?: (refusal: NfoRefusal) => void,
): Promise<string | null> {
  const read = await readBoundedTextFile(candidate, LOCAL_NFO_MAX_BYTES);
  if (read.ok) return read.text;
  // A missing candidate is the common case (most files have no sidecar) and is
  // not a refusal. Every other reason is: the file exists and the bound stopped
  // it, which a scan must be able to count.
  if (read.reason === "missing") return null;
  const reason: NfoRefusal["reason"] =
    read.reason === "grew-past-cap" ? "grew-while-reading" : read.reason;
  onRefusal?.({
    path: candidate,
    reason,
    ...(read.bytes === undefined ? {} : { bytes: read.bytes }),
    ...(read.cap === undefined ? {} : { cap: read.cap }),
  });
  return null;
}

/**
 * The NFO that belongs to a movie: the same stem, then `movie.nfo` in the same
 * folder. A missing or unreadable file is no facts, never a failure: the NFO is
 * an optional rung-1 signal and the name still has its own answer.
 */
export async function readNfo(
  file: string,
  onRefusal?: (refusal: NfoRefusal) => void,
): Promise<NfoFacts | null> {
  const directory = path.dirname(file);
  const stem = path.basename(file, path.extname(file));
  const candidates = [path.join(directory, `${stem}.nfo`), path.join(directory, "movie.nfo")];
  for (const candidate of candidates) {
    const text = await readNfoText(candidate, onRefusal);
    if (text !== null) return parseNfoText(text);
    // Try the next conventional name; absence is not an error.
  }
  return null;
}

/** The tag value a template may use, or null when the file did not say. */
export function tagOrNull(
  tags: Readonly<Record<string, string>>,
  ...names: readonly string[]
): string | null {
  for (const name of names) {
    const value = tags[name];
    if (value !== undefined && value.trim().length > 0) return displaySafe(value);
  }
  return null;
}
