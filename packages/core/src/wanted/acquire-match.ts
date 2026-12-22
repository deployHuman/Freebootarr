/**
 * Wanted query building, release-name matching and quality extraction.
 *
 * These are the media-specific facts the acquisition pass reads from a wanted
 * subject name and a release title: what to search for, whether a release
 * plausibly names the wanted subject, and what quality it states. The
 * orchestration and candidate evaluation live in `acquire-evaluate.ts`; the
 * public surface is re-exported by `acquire.ts`.
 */

import type { MediaType } from "../domain.js";
import type { Release } from "../indexers/index.js";
import {
  MOVIE_SOURCES,
  type MovieCandidate,
  type MovieResolution,
  type MovieSource,
} from "../engine/media/movie.js";
import type { MusicCandidate } from "../engine/media/music.js";
import {
  TV_RESOLUTIONS,
  TV_SOURCES,
  type TvCandidate,
  type TvResolution,
  type TvSource,
} from "../engine/media/tv.js";
import { parseReleaseName } from "../parser/index.js";
import { foldKey } from "../text/index.js";
import { parseTvSubjectId, tvSeriesTitleFromSubjectName } from "../library/episodes.js";
import { parseMovieTitleYear } from "../library/naming.js";

const MUSIC_LOSSLESS_CATEGORY = 311;

/** Canonical category family root per media type; shared by evaluation and manual subject inference. */
export const MEDIA_CATEGORY_ROOT: Readonly<Record<MediaType, number>> = {
  music: 300,
  movie: 100,
  tv: 200,
};

const MOVIE_SOURCE_SET: ReadonlySet<string> = new Set(MOVIE_SOURCES);
const MOVIE_RESOLUTION_SET: ReadonlySet<string> = new Set<MovieResolution>([
  "480p",
  "576p",
  "720p",
  "1080p",
  "2160p",
]);
const TV_SOURCE_SET: ReadonlySet<string> = new Set(TV_SOURCES);
const TV_RESOLUTION_SET: ReadonlySet<string> = new Set(TV_RESOLUTIONS);

function isMovieSource(value: string): value is MovieSource {
  return MOVIE_SOURCE_SET.has(value);
}

export interface MusicWantedQuery {
  readonly artist: string;
  readonly title: string;
  /** The single free-text query sent to indexers. */
  readonly query: string;
}

export interface ExtractedMusicQuality {
  readonly lossless?: boolean;
  readonly bitrateKbps?: number;
  readonly bitDepth?: number;
}

export interface MovieWantedQuery {
  readonly title: string;
  readonly year: number | null;
  readonly tmdbId?: string;
  readonly imdbId?: string;
  /** The single free-text query sent to indexers. */
  readonly query: string;
  /**
   * The provider's original title when `title` is a localized display title.
   * Only searched when the display query yields no approved release.
   */
  readonly alternativeTitle?: string;
}

export interface ExtractedMovieQuality {
  readonly source?: MovieSource;
  readonly resolution?: MovieResolution;
}

export interface TvWantedQuery {
  readonly seriesTitle: string;
  readonly seriesKey: string;
  readonly season: number | null;
  readonly episodes: readonly number[];
  readonly absolute: number | null;
  /** The single free-text query sent to indexers. */
  readonly query: string;
  /** Original title fallback; see {@link MovieWantedQuery.alternativeTitle}. */
  readonly alternativeTitle?: string;
}

export interface ExtractedTvQuality {
  readonly source?: TvSource;
  readonly resolution?: TvResolution;
}

export interface TvReleaseFacts extends ExtractedTvQuality {
  readonly releaseGroup: string | null;
  readonly seasons: readonly number[];
  readonly episodes: readonly number[];
  readonly absolute: number | null;
  readonly absoluteRange: readonly [number, number] | null;
  readonly seasonPack: boolean;
}

export type WantedAcquireCandidateQuality =
  | ExtractedMusicQuality
  | ExtractedMovieQuality
  | ExtractedTvQuality;

function parsedTokens(value: string): readonly string[] {
  const folded = foldKey(value);
  return folded.length === 0 ? [] : folded.split(" ");
}

export function containsTokens(haystack: readonly string[], needle: readonly string[]): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  for (let start = 0; start + needle.length <= haystack.length; start += 1) {
    let matches = true;
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (haystack[start + offset] !== needle[offset]) {
        matches = false;
        break;
      }
    }
    if (matches) return true;
  }
  return false;
}

/** Split the music domain's display name (`Artist — Release`) into search terms. */
export function musicSearchQueryOf(subjectName: string): MusicWantedQuery | null {
  const trimmed = subjectName.trim();
  if (trimmed.length === 0) return null;
  const separator = trimmed.indexOf(" — ");
  const artist = separator === -1 ? "" : trimmed.slice(0, separator).trim();
  const title = (separator === -1 ? trimmed : trimmed.slice(separator + 3)).trim();
  const query = [artist, title].filter((part) => part.length > 0).join(" ").trim();
  if (title.length === 0 || query.length === 0) return null;
  return { artist, title, query };
}

/** Whether a release name plausibly names the wanted artist and album. */
export function musicReleaseMatches(
  query: Pick<MusicWantedQuery, "artist" | "title">,
  releaseTitle: string,
): boolean {
  const haystack = parsedTokens(releaseTitle);
  const titleTokens = parsedTokens(query.title);
  if (!containsTokens(haystack, titleTokens)) return false;
  const artistTokens = parsedTokens(query.artist);
  return artistTokens.length === 0 || containsTokens(haystack, artistTokens);
}

/**
 * Read audio quality from a release name and its indexer categories.
 *
 * The generic parser is film/TV shaped (source, resolution, revision), so the
 * music ladder needs its own facts: FLAC/ALAC or an audio-lossless category is
 * lossless, an explicit bit depth refines it, and an explicit bitrate places a
 * lossy release. Nothing is guessed: an unlabelled name stays unknown and the
 * music policy rejects it as `quality_unknown`.
 */
export function extractMusicQuality(
  release: Pick<Release, "title" | "categories">,
): ExtractedMusicQuality {
  const title = release.title;
  const losslessToken = /\b(?:flac|alac|ape|wav|aiff|aif|dsd|dsf|dff|hi-?res)\b/i.test(title);
  const losslessCategory = release.categories.includes(MUSIC_LOSSLESS_CATEGORY);
  const depth =
    /\b24\s*[-_ ]?bits?\b|(?:^|[^0-9])24\s*[-/]\s*(?:44(?:\.1)?|48|88(?:\.2)?|96|176(?:\.4)?|192)/i.test(title)
      ? 24
      : /\b16\s*[-_ ]?bits?\b|(?:^|[^0-9])16\s*[-/]\s*(?:44(?:\.1)?|48)/i.test(title)
        ? 16
        : undefined;
  if (losslessToken || losslessCategory) {
    return { lossless: true, ...(depth === undefined ? {} : { bitDepth: depth }) };
  }
  const bitrateMatch =
    /(?:^|[^0-9])(128|192|256|320)\s*(?:kbps|kb\/s|k)(?![a-z0-9])/i.exec(title) ??
    /\b(?:mp3|mpeg)[^0-9]{0,12}(128|192|256|320)(?!\d)/i.exec(title) ??
    /@\s*(128|192|256|320)(?!\d)/i.exec(title) ??
    /\bmp3[-_ ]?(128|192|256|320)\b/i.exec(title);
  if (bitrateMatch?.[1] !== undefined) {
    return { bitrateKbps: Number(bitrateMatch[1]) };
  }
  if (/\bv0\b|\bvbr\s*v0\b/i.test(title)) return { bitrateKbps: 245 };
  return {};
}

export function releaseTokens(value: string): string[] {
  return foldKey(value).split(" ").filter((token) => token.length > 0);
}

const MOVIE_YEAR_TOKEN = /^(?:18[7-9]\d|19\d{2}|20\d{2}|2100)$/;

/**
 * Split a movie wanted subject (`Title (Year)`, provider id optional) into the
 * search terms and identifiers the movie search request uses. The year is only
 * read when the name states one; an absent year stays absent.
 */
export function movieSearchQueryOf(subjectName: string, subjectId = ""): MovieWantedQuery | null {
  const trimmed = subjectName.trim();
  if (trimmed.length === 0) return null;
  let title = trimmed;
  let year: number | null = null;
  const match = parseMovieTitleYear(trimmed, {
    allowBareYear: true,
    allowAttachedYear: true,
    minYear: 1870,
    maxYear: 2100,
  });
  if (match !== null && match.title.length > 0 && match.year !== null) {
    title = match.title;
    year = match.year;
  }
  if (title.length === 0) return null;
  const provider = /^(tmdb|imdb):(.+)$/i.exec(subjectId.trim());
  const providerId = provider?.[2]?.trim() ?? "";
  const providerName = provider?.[1]?.toLowerCase();
  return {
    title,
    year,
    ...(providerId.length === 0 || providerName === undefined
      ? {}
      : providerName === "tmdb"
        ? { tmdbId: providerId }
        : { imdbId: providerId }),
    query: title,
  };
}

/**
 * The release year a movie release name states. Scene names put the year after
 * the title and before the quality, so the last standalone four-digit token is
 * the year; the parser is the fallback for names that spell it differently.
 */
export function movieReleaseYearOf(releaseTitle: string): number | null {
  let found: number | null = null;
  for (const token of releaseTitle.split(/[^0-9A-Za-z]+/)) {
    if (MOVIE_YEAR_TOKEN.test(token)) found = Number(token);
  }
  if (found !== null) return found;
  const parsed = parseReleaseName(releaseTitle);
  return parsed.ok ? (parsed.release.year ?? null) : null;
}

/** Whether a release name plausibly names the wanted film, including its year. */
export function movieReleaseMatches(
  query: Pick<MovieWantedQuery, "title" | "year" | "alternativeTitle">,
  releaseTitle: string,
): boolean {
  if (!movieTitleMatches(query, releaseTitle)) return false;
  if (query.year === null) return true;
  const releaseYear = movieReleaseYearOf(releaseTitle);
  return releaseYear === null || releaseYear === query.year;
}

export function movieTitleMatches(
  query: Pick<MovieWantedQuery, "title" | "alternativeTitle">,
  releaseTitle: string,
): boolean {
  const tokens = releaseTokens(releaseTitle);
  return (
    containsTokens(tokens, releaseTokens(query.title)) ||
    (query.alternativeTitle !== undefined &&
      containsTokens(tokens, releaseTokens(query.alternativeTitle)))
  );
}

/**
 * Read film quality (source and resolution) from a release name through the
 * shared parser. A value the movie ladder does not place (SDTV, CAM) stays
 * absent so the policy rejects it as unknown instead of ranking it.
 */
export function movieQualityOf(releaseTitle: string): {
  readonly source: MovieSource | null;
  readonly resolution: MovieResolution | null;
  readonly releaseGroup: string | null;
} {
  const parsed = parseReleaseName(releaseTitle);
  if (!parsed.ok) return { source: null, resolution: null, releaseGroup: null };
  const quality = parsed.release.quality;
  const source = quality.source?.value;
  const resolution = quality.resolution?.value;
  return {
    source: source !== undefined && isMovieSource(source) ? source : null,
    resolution:
      resolution !== undefined && MOVIE_RESOLUTION_SET.has(resolution)
        ? resolution
        : null,
    releaseGroup: parsed.release.group?.name ?? null,
  };
}

const TV_NAME_COORDINATES =
  /^(.*?)[\s\-–—:|]+(?:S(\d{1,4})(?:E(\d+(?:[-,]\d+)*))?|#(\d+))\s*$/i;

function expandEpisodeList(text: string): number[] {
  const episodes: number[] = [];
  for (const part of text.split(",")) {
    const range = /^(\d{1,4})-(\d{1,4})$/.exec(part.trim());
    if (range !== null) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      if (Number.isSafeInteger(start) && Number.isSafeInteger(end) && start > 0 && end >= start && end - start <= 1000) {
        for (let value = start; value <= end; value += 1) episodes.push(value);
      }
      continue;
    }
    const value = Number(part);
    if (Number.isSafeInteger(value) && value > 0) episodes.push(value);
  }
  return [...new Set(episodes)].sort((left, right) => left - right);
}

function tvNameCoordinatesOf(subjectName: string): {
  readonly seriesTitle: string;
  readonly season: number | null;
  readonly episodes: readonly number[];
  readonly absolute: number | null;
} | null {
  const match = TV_NAME_COORDINATES.exec(subjectName.trim());
  if (match === null) return null;
  const seriesTitle = (match[1] ?? "").trim();
  if (seriesTitle.length === 0) return null;
  if (match[4] !== undefined) {
    const absolute = Number(match[4]);
    return Number.isSafeInteger(absolute) && absolute > 0
      ? { seriesTitle, season: null, episodes: [], absolute }
      : null;
  }
  const season = Number(match[2]);
  if (!Number.isSafeInteger(season) || season < 0) return null;
  return {
    seriesTitle,
    season,
    episodes: match[3] === undefined ? [] : expandEpisodeList(match[3]),
    absolute: null,
  };
}

/**
 * Split a TV wanted subject into the series title, its identity and the
 * coordinates a search request needs. The subject id is the authority for the
 * coordinates; the display name supplies the title (and coordinates when an
 * older item predates the id grammar).
 */
export function tvSearchQueryOf(subjectName: string, subjectId = ""): TvWantedQuery | null {
  const parsedId = parseTvSubjectId(subjectId.trim());
  const fromName = tvNameCoordinatesOf(subjectName);
  const seriesTitle =
    fromName?.seriesTitle ?? tvSeriesTitleFromSubjectName(subjectName);
  if (seriesTitle.length === 0) return null;
  const season = parsedId?.seasonNumber ?? fromName?.season ?? null;
  const episodes = parsedId !== null ? parsedId.episodes : (fromName?.episodes ?? []);
  const absolute = parsedId?.absolute ?? fromName?.absolute ?? null;
  if (season === null && absolute === null) return null;
  return {
    seriesTitle,
    seriesKey: parsedId?.seriesKey ?? "",
    season,
    episodes: season === null ? [] : [...episodes],
    absolute,
    query: seriesTitle,
  };
}

/**
 * Read television quality and episode coordinates from a release name through
 * the shared parser. A value the TV ladder does not place stays absent so the
 * policy rejects it as unknown instead of ranking it.
 */
export function tvReleaseFacts(releaseTitle: string): TvReleaseFacts {
  const parsed = parseReleaseName(releaseTitle);
  if (!parsed.ok) {
    return {
      releaseGroup: null,
      seasons: [],
      episodes: [],
      absolute: null,
      absoluteRange: null,
      seasonPack: false,
    };
  }
  const release = parsed.release;
  const quality = release.quality;
  const source = quality.source?.value;
  const resolution = quality.resolution?.value;
  return {
    ...(source !== undefined && TV_SOURCE_SET.has(source) ? { source: source } : {}),
    ...(resolution !== undefined && TV_RESOLUTION_SET.has(resolution)
      ? { resolution: resolution }
      : {}),
    releaseGroup: release.group?.name ?? null,
    seasons: [...release.seasons],
    episodes: [...release.episodes],
    absolute: release.absolute ?? null,
    absoluteRange: release.absoluteRange ?? null,
    seasonPack: release.flags.seasonPack,
  };
}

export function tvQualityOf(releaseTitle: string): ExtractedTvQuality {
  const facts = tvReleaseFacts(releaseTitle);
  return {
    ...(facts.source === undefined ? {} : { source: facts.source }),
    ...(facts.resolution === undefined ? {} : { resolution: facts.resolution }),
  };
}

function tvFactsMatch(
  query: Pick<TvWantedQuery, "seriesTitle" | "season" | "episodes" | "absolute" | "alternativeTitle">,
  facts: TvReleaseFacts,
  releaseTitle: string,
): boolean {
  const tokens = releaseTokens(releaseTitle);
  if (
    !containsTokens(tokens, releaseTokens(query.seriesTitle)) &&
    !(query.alternativeTitle !== undefined &&
      containsTokens(tokens, releaseTokens(query.alternativeTitle)))
  ) {
    return false;
  }
  if (query.absolute !== null) {
    if (facts.absolute !== null) return facts.absolute === query.absolute;
    if (facts.absoluteRange !== null) {
      return query.absolute >= facts.absoluteRange[0] && query.absolute <= facts.absoluteRange[1];
    }
    return false;
  }
  if (query.season === null || !facts.seasons.includes(query.season)) return false;
  if (query.episodes.length === 0) {
    // A single-season pack is wanted: neither an episode release nor a
    // multi-season boxset (which would import other seasons against this
    // decision) satisfies it.
    return (
      facts.seasonPack &&
      facts.episodes.length === 0 &&
      facts.seasons.length === 1 &&
      facts.seasons[0] === query.season
    );
  }
  return query.episodes.some((episode) => facts.episodes.includes(episode));
}

/** Whether a release name plausibly names the wanted series and episode(s). */
export function tvReleaseMatches(
  query: Pick<TvWantedQuery, "seriesTitle" | "season" | "episodes" | "absolute" | "alternativeTitle">,
  releaseTitle: string,
): boolean {
  return tvFactsMatch(query, tvReleaseFacts(releaseTitle), releaseTitle);
}

/** Match against facts already parsed by the caller. */
export function tvFactsMatchRelease(
  query: Pick<TvWantedQuery, "seriesTitle" | "season" | "episodes" | "absolute" | "alternativeTitle">,
  facts: TvReleaseFacts,
  releaseTitle: string,
): boolean {
  return tvFactsMatch(query, facts, releaseTitle);
}

/**
 * The engine inputs for one release, shared by automatic evaluation and a
 * manual override. The media policy owns the quality ladder; these builders
 * only translate release facts into the fields that ladder reads.
 */
export function musicCandidateOf(
  release: Pick<Release, "title" | "sizeBytes" | "seeders" | "categories">,
  quality: ExtractedMusicQuality = extractMusicQuality(release),
): MusicCandidate {
  return {
    title: release.title,
    ...(release.sizeBytes === null ? {} : { sizeBytes: release.sizeBytes }),
    ...(release.seeders === null ? {} : { seeders: release.seeders }),
    ...(quality.lossless === undefined ? {} : { lossless: quality.lossless }),
    ...(quality.bitrateKbps === undefined ? {} : { bitrateKbps: quality.bitrateKbps }),
    ...(quality.bitDepth === undefined ? {} : { bitDepth: quality.bitDepth }),
  };
}

export function movieCandidateOf(
  release: Pick<Release, "title" | "sizeBytes" | "seeders">,
  quality: ReturnType<typeof movieQualityOf> = movieQualityOf(release.title),
  year: number | null = movieReleaseYearOf(release.title),
): MovieCandidate {
  return {
    title: release.title,
    ...(year === null ? {} : { year }),
    ...(quality.source === null ? {} : { source: quality.source }),
    ...(quality.resolution === null ? {} : { resolution: quality.resolution }),
    ...(quality.releaseGroup === null ? {} : { releaseGroup: quality.releaseGroup }),
    ...(release.sizeBytes === null ? {} : { sizeBytes: release.sizeBytes }),
    ...(release.seeders === null ? {} : { seeders: release.seeders }),
  };
}

export function tvCandidateOf(
  release: Pick<Release, "title" | "sizeBytes" | "seeders">,
  facts: TvReleaseFacts = tvReleaseFacts(release.title),
  context: {
    readonly title?: string;
    readonly season?: number | null;
    readonly episodes?: readonly number[];
    readonly absolute?: number | null;
  } = {},
): TvCandidate {
  return {
    title: context.title ?? release.title,
    ...(facts.source === undefined ? {} : { source: facts.source }),
    ...(facts.resolution === undefined ? {} : { resolution: facts.resolution }),
    ...(facts.releaseGroup === null ? {} : { releaseGroup: facts.releaseGroup }),
    ...(context.season === undefined || context.season === null ? {} : { season: context.season }),
    ...(context.episodes === undefined || context.episodes.length === 0
      ? {}
      : { episodes: context.episodes }),
    ...(context.absolute === undefined || context.absolute === null
      ? {}
      : { absolute: context.absolute }),
    ...(release.sizeBytes === null ? {} : { sizeBytes: release.sizeBytes }),
    ...(release.seeders === null ? {} : { seeders: release.seeders }),
  };
}
