/**
 * Rating what an adopted file already is.
 *
 * An adopted row must compare with an imported one, or every pre-existing file
 * looks infinitely upgradeable: `decideUpgrade` needs an ordinal baseline and
 * the pre-weight components the score is built from. The rating comes from the
 * same media policy an acquisition uses — `music.quality` or `movie.quality`
 * and whatever scorers are registered — so this module owns the mapping from
 * file facts to a candidate, not a second ladder.
 *
 * A file that cannot be placed is `unrated`: `quality` and `components` are
 * null, and the comparison excludes it rather than inventing rank 0.
 */

import type { DecisionQuality } from "../decisions.js";
import type { MediaType } from "../domain.js";
import {
  MOVIE_RESOLUTIONS,
  MOVIE_SOURCES,
  TV_RESOLUTIONS,
  TV_SOURCES,
  createMoviePolicy,
  createMusicPolicy,
  createTvPolicy,
  type MediaPolicy,
  type MovieCandidate,
  type MovieResolution,
  type MovieSource,
  type MusicCandidate,
  type Rating,
  type TvCandidate,
  type TvResolution,
  type TvSource,
} from "../engine/index.js";
import { displaySafe } from "../text/names.js";
import type { MusicFolderFacts, MovieNameFacts, TvNameFacts } from "./name-facts.js";
import type { ScanAudioFacts, ScanTemplateValues } from "./scan-types.js";
import type { QualityResolution, QualitySource } from "../parser/index.js";

const MOVIE_SOURCE_SET: ReadonlySet<string> = new Set(MOVIE_SOURCES);
const TV_SOURCE_SET: ReadonlySet<string> = new Set(TV_SOURCES);
const TV_RESOLUTION_SET: ReadonlySet<string> = new Set(TV_RESOLUTIONS);
const MOVIE_RESOLUTION_SET: ReadonlySet<string> = new Set(MOVIE_RESOLUTIONS);

function movieSource(value: QualitySource | null): MovieSource | null {
  return value !== null && MOVIE_SOURCE_SET.has(value) ? (value as MovieSource) : null;
}

function movieResolution(value: QualityResolution | null): MovieResolution | null {
  return value !== null && MOVIE_RESOLUTION_SET.has(value) ? value : null;
}

export interface AdoptionRating {
  readonly quality: DecisionQuality | null;
  readonly components: Readonly<Record<string, number>> | null;
}

export interface AdoptionRater {
  rateMovie(candidate: MovieCandidate): Rating;
  rateMusic(candidate: MusicCandidate): Rating;
  rateTv(candidate: TvCandidate): Rating;
}

/** The default rater, built from the same media policies an install ships. */
export function defaultAdoptionRater(): AdoptionRater {
  const movie: MediaPolicy<MovieCandidate> = createMoviePolicy();
  const music: MediaPolicy<MusicCandidate> = createMusicPolicy();
  const tv: MediaPolicy<TvCandidate> = createTvPolicy();
  return {
    rateMovie: (candidate) => movie.rate(candidate),
    rateMusic: (candidate) => music.rate(candidate),
    rateTv: (candidate) => tv.rate(candidate),
  };
}

function fromRating(rating: Rating): AdoptionRating {
  if (rating.rank < 0) return { quality: null, components: null };
  return {
    quality: {
      raterId: rating.raterId,
      raterVersion: rating.raterVersion,
      rank: rating.rank,
      label: rating.label,
    },
    components: rating.components,
  };
}

function yearOf(value: string | undefined): number | null {
  if (value === undefined) return null;
  const match = /^(\d{4})/.exec(value.trim());
  if (match === null) return null;
  const year = Number(match[1]);
  return Number.isInteger(year) && year >= 1800 && year <= 2200 ? year : null;
}

export function rateMovie(
  facts: MovieNameFacts,
  sizeBytes: number,
  rater: AdoptionRater,
): AdoptionRating {
  const title = displaySafe(facts.title);
  const source = movieSource(facts.source);
  const resolution = movieResolution(facts.resolution);
  if (title.length === 0 || source === null || resolution === null) {
    return { quality: null, components: null };
  }
  return fromRating(
    rater.rateMovie({
      title,
      ...(facts.year === null ? {} : { year: facts.year }),
      source,
      resolution,
      sizeBytes,
    }),
  );
}

function tvSource(value: QualitySource | null): TvSource | null {
  return value !== null && TV_SOURCE_SET.has(value) ? value : null;
}

function tvResolution(value: QualityResolution | null): TvResolution | null {
  return value !== null && TV_RESOLUTION_SET.has(value) ? value : null;
}

/**
 * An episode's quality is the same source × resolution ladder a film uses, with
 * television's own rungs (SDTV, HDTV, DVD). A name that cannot be placed is
 * unrated, never rank 0.
 */
export function rateTv(
  facts: TvNameFacts,
  sizeBytes: number,
  rater: AdoptionRater,
): AdoptionRating {
  const title = displaySafe(facts.seriesTitle);
  if (title.length === 0) return { quality: null, components: null };
  const source = tvSource(facts.source);
  const resolution = tvResolution(facts.resolution);
  return fromRating(
    rater.rateTv({
      title,
      ...(source === null ? {} : { source }),
      ...(resolution === null ? {} : { resolution }),
      sizeBytes,
    }),
  );
}

export function tvTemplateValues(
  facts: TvNameFacts,
  rating: AdoptionRating,
  file: string,
  year: number | null = null,
): ScanTemplateValues {
  const effectiveYear = year ?? facts.year;
  return {
    series: displaySafe(facts.seriesTitle),
    ...(facts.season === null ? {} : { season: facts.season }),
    ...(facts.episode === null ? {} : { episode: facts.episode }),
    ...(facts.absolute === null ? {} : { absolute: facts.absolute }),
    ...(effectiveYear === null ? {} : { year: effectiveYear }),
    ...(rating.quality === null ? {} : { quality: rating.quality.label }),
    ext: extensionOf(file),
  };
}

export function movieTemplateValues(
  facts: MovieNameFacts,
  rating: AdoptionRating,
  file: string,
): ScanTemplateValues {
  return {
    title: displaySafe(facts.title),
    ...(facts.year === null ? {} : { year: facts.year }),
    ...(rating.quality === null ? {} : { quality: rating.quality.label }),
    ext: extensionOf(file),
  };
}

export function rateMusic(
  audio: ScanAudioFacts | null,
  title: string,
  sizeBytes: number,
  rater: AdoptionRater,
): AdoptionRating {
  if (audio === null) return { quality: null, components: null };
  return fromRating(
    rater.rateMusic({
      title: displaySafe(title),
      lossless: audio.lossless,
      ...(audio.bitrateKbps === null ? {} : { bitrateKbps: audio.bitrateKbps }),
      ...(audio.bitDepth === null ? {} : { bitDepth: audio.bitDepth }),
      sizeBytes,
    }),
  );
}

export function musicTemplateValues(
  tags: Readonly<Record<string, string>>,
  folder: MusicFolderFacts,
  rating: AdoptionRating,
  file: string,
): ScanTemplateValues {
  const year = yearOf(tags.DATE);
  const albumartist = folder.albumArtist ?? (folder.compilation ? "Various Artists" : "");
  return {
    albumartist,
    release: folder.album ?? "",
    // A single-disc file often carries DISCNUMBER=1; the default template must
    // not grow a "Disc 1" folder it never had.
    ...(folder.multiDisc && folder.discNumber !== null ? { disc: folder.discNumber } : {}),
    ...(folder.trackNumber === null ? {} : { track: folder.trackNumber }),
    title: folder.title,
    ...(year === null ? {} : { year }),
    ...(rating.quality === null ? {} : { quality: rating.quality.label }),
    ext: extensionOf(file),
    compilation: folder.compilation,
    multiDisc: folder.multiDisc,
  };
}

function extensionOf(file: string): string {
  const index = file.lastIndexOf(".");
  return index <= 0 ? "" : file.slice(index + 1).toLowerCase();
}

/** The media type an adoption rating belongs to; kept explicit at call sites. */
export type RatedMediaType = Extract<MediaType, "music" | "movie">;
