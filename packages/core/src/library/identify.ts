/**
 * The identification ladder: what a file already is, and how sure we are.
 *
 * Rung 1 is an id the file itself carries; rung 2 is the release parser; rung 3
 * is the folder shape; rung 4 is a MusicBrainz release whose track count and
 * durations match the folder; rung 5 is an opt-in fingerprint. The rules are the
 * network scan's: two independent signals are `confirmed`, one is `possible`,
 * and nothing stays `unmatched` with a reason.
 *
 * A music album is decided once per folder, because a track count is an album
 * fact. A movie is decided per file. A TV file is bound through its series
 * folder/NFO and its SxxEyy coordinates.
 */

import path from "node:path";

import { CONFIG } from "../config/index.js";
import { mapBounded } from "../concurrency.js";
import type { MetadataProvider } from "../metadata/index.js";
import { isMediaType, type MediaType } from "../domain.js";
import { asciiSlug, displaySafe, foldKey } from "../text/names.js";
import {
  discFolderNumber,
  movieNameFacts,
  musicFolderFacts,
  readNfo,
  tmdbIdFromName,
  tvNameFacts,
  type MusicFolderFacts,
  type MovieNameFacts,
  type NfoFacts,
  type NfoRefusal,
  type TvNameFacts,
} from "./name-facts.js";
import {
  movieTemplateValues,
  musicTemplateValues,
  rateMovie,
  rateMusic,
  rateTv,
  tvTemplateValues,
  type AdoptionRating,
  type AdoptionRater,
} from "./rating.js";
import { musicBrainzIds, readEmbeddedTags, type TagRefusal } from "./tags.js";
import { tvCoordinatesFromFacts } from "./episodes.js";
import type { ReleaseLookup } from "./lookup.js";
import type { WalkedFile } from "./walk.js";
import type {
  ScanAudioFacts,
  ScanConfidence,
  ScanFacts,
  ScanRung,
  ScanSubject,
  ScanTemplateValues,
} from "./scan-types.js";

export interface GroupMatch {
  readonly confidence: ScanConfidence;
  readonly rung: ScanRung | null;
  readonly subject: ScanSubject | null;
  readonly reason: string;
}

export interface FingerprintAlbumResult {
  readonly confidence: ScanConfidence;
  readonly rung: 5 | null;
  readonly subject: ScanSubject | null;
  readonly reason: string;
}

/** The fingerprint seam; a test injects a deterministic album answer. */
export type FingerprintAlbum = (
  files: readonly string[],
  signal?: AbortSignal,
) => Promise<FingerprintAlbumResult>;

export interface ExternalMatch {
  readonly subject: ScanSubject;
  readonly reason: string;
}

/**
 * One local file a bound refused, and why.
 *
 * The readers keep refusing to guess: a cap is a value, not an error, so the
 * scan still identifies the subject from its name and folder. This record is
 * the other half of that rule — a refused file is counted and named instead of
 * disappearing, because a library with a systemic bad sidecar looks exactly
 * like a library with none until someone can see the count.
 */
export type IdentifyRefusal =
  | ({ readonly kind: "nfo" } & NfoRefusal)
  | ({ readonly kind: "tags" } & TagRefusal);

export interface IdentifyOptions {
  readonly root: string;
  readonly mediaType: MediaType;
  readonly rater: AdoptionRater;
  readonly lookup?: ReleaseLookup | undefined;
  readonly fingerprint?: FingerprintAlbum | undefined;
  readonly fingerprintEnabled: boolean;
  /** What another app already matched, keyed by absolute path. */
  readonly external?: ReadonlyMap<string, ExternalMatch> | undefined;
  /** Shared across roots, so a scan cannot spend one budget per directory. */
  readonly lookupBudget: { remaining: number };
  readonly lookupCandidates: number;
  readonly trackDurationToleranceMs: number;
  /** Files read at once; `CONFIG.library.readConcurrency` by default. */
  readonly readConcurrency?: number | undefined;
  /**
   * Called before each file is opened. The scan passes the foreground gate here
   * so a person's request is served between files rather than after all of
   * them; a test passes nothing and reads as fast as the disk allows.
   */
  readonly pause?: (() => Promise<void>) | undefined;
  readonly signal?: AbortSignal | undefined;
  /** Called once per file a byte cap refused; the scan aggregates and logs it. */
  readonly onRefusal?: ((refusal: IdentifyRefusal) => void) | undefined;
}

export interface IdentifiedFile {
  readonly file: WalkedFile;
  readonly facts: ScanFacts;
  readonly confidence: ScanConfidence;
  readonly rung: ScanRung | null;
  readonly subject: ScanSubject | null;
  readonly action: "adopt" | "none";
  readonly reason: string;
}

interface FileFacts {
  readonly file: WalkedFile;
  readonly tags: Readonly<Record<string, string>>;
  readonly audio: ScanAudioFacts | null;
  readonly folder: MusicFolderFacts | null;
  readonly movie: MovieNameFacts | null;
  readonly nfo: NfoFacts | null;
  readonly rating: AdoptionRating;
  readonly template: ScanTemplateValues;
}

async function factsOf(
  file: WalkedFile,
  root: string,
  mediaType: MediaType,
  rater: AdoptionRater,
  onRefusal?: (refusal: IdentifyRefusal) => void,
): Promise<FileFacts> {
  if (mediaType === "movie") {
    const movie = movieNameFacts(file.path);
    const nfo = await readNfo(file.path, (refusal) =>
      onRefusal?.({ kind: "nfo", ...refusal }),
    );
    const rating = rateMovie(movie, file.stat.size, rater);
    return {
      file,
      tags: {},
      audio: null,
      folder: null,
      movie,
      nfo,
      rating,
      template: movieTemplateValues(movie, rating, file.path),
    };
  }

  const embedded = await readEmbeddedTags(file.path, file.stat.size, (refusal) =>
    onRefusal?.({ kind: "tags", ...refusal }),
  );
  const tags = embedded?.fields ?? {};
  const folder = musicFolderFacts(file.path, root, tags);
  const rating = rateMusic(embedded?.audio ?? null, folder.title, file.stat.size, rater);
  return {
    file,
    tags,
    audio: embedded?.audio ?? null,
    folder,
    movie: null,
    nfo: null,
    rating,
    template: musicTemplateValues(tags, folder, rating, file.path),
  };
}

function factsOfFile(facts: FileFacts, trackCount: number | null): ScanFacts {
  const audio =
    facts.audio === null || trackCount === null
      ? facts.audio
      : { ...facts.audio, trackCount };
  return {
    tags: facts.tags,
    audio,
    quality: facts.rating.quality,
    components: facts.rating.components,
    revision: facts.movie?.revision ?? null,
    template: facts.template,
  };
}

/**
 * The folder that identifies one album: its parent, or the grandparent when the
 * parent is a disc folder (`Disc 1`, `CD2`), so a multi-disc release groups as
 * one album rather than one per disc.
 *
 * Exported because the scan needs the same key to decide how to cut a walk into
 * batches. Two definitions of "which album is this file in" would be two
 * answers to the same question, and the second one is always the stale one.
 */
export function albumFolderOf(file: string): string {
  const parent = path.dirname(file);
  return discFolderNumber(path.basename(parent)) === null ? parent : path.dirname(parent);
}

function relativeAlbumOf(root: string, file: string): string {
  const relative = path.relative(root, albumFolderOf(file));
  return relative === "" ? path.basename(root) : relative;
}

function groupByAlbum(files: readonly FileFacts[]): Map<string, FileFacts[]> {
  const groups = new Map<string, FileFacts[]>();
  for (const facts of files) {
    const key = albumFolderOf(facts.file.path);
    const list = groups.get(key);
    if (list === undefined) groups.set(key, [facts]);
    else list.push(facts);
  }
  return groups;
}

function musicSubject(
  folder: MusicFolderFacts,
  relativeAlbum: string,
  releaseId: string | null,
  albumName: string | null,
): ScanSubject {
  const name = displaySafe(albumName ?? folder.album ?? relativeAlbum);
  return {
    kind: "release",
    id: releaseId ?? `folder:${asciiSlug(relativeAlbum)}`,
    name: name.length === 0 ? relativeAlbum : name,
  };
}

function movieMatch(facts: FileFacts, options: IdentifyOptions): GroupMatch {
  const external = options.external?.get(facts.file.path);
  const nameId = tmdbIdFromName(path.basename(facts.file.path));
  const tmdbId = nameId ?? facts.nfo?.tmdbId ?? null;
  if (external !== undefined) {
    if (tmdbId !== null && external.subject.id !== `tmdb:${tmdbId}`) {
      return {
        confidence: "unmatched",
        rung: null,
        subject: null,
        reason: "external-disagreement",
      };
    }
    return {
      confidence: "confirmed",
      rung: 1,
      subject: external.subject,
      reason: external.reason,
    };
  }
  const title = displaySafe(facts.nfo?.title ?? facts.movie?.title ?? "");
  const year = facts.movie?.year ?? facts.nfo?.year ?? null;
  const name = title.length === 0 ? null : year === null ? title : `${title} (${year})`;

  if (tmdbId !== null) {
    return {
      confidence: "confirmed",
      rung: 1,
      subject: {
        kind: "movie",
        id: `tmdb:${tmdbId}`,
        name: name ?? `tmdb:${tmdbId}`,
      },
      reason: nameId !== null ? "name-tmdb-id" : "nfo-tmdb-id",
    };
  }

  if (title.length > 0) {
    const full =
      facts.movie !== null &&
      facts.movie.confidence !== null &&
      facts.movie.confidence >= CONFIG.import.titleMatchConfidence.default &&
      year !== null;
    return {
      confidence: full ? "confirmed" : "possible",
      rung: 2,
      subject: {
        kind: "movie",
        id: asciiSlug(year === null ? title : `${title}-${year}`),
        name: name ?? title,
      },
      reason: full ? "release-parser" : "release-parser-partial",
    };
  }

  return { confidence: "unmatched", rung: null, subject: null, reason: "name-unparsed" };
}

function compareDurations(
  files: readonly FileFacts[],
  tracks: readonly (number | null)[],
  toleranceMs: number,
): { readonly count: boolean; readonly durations: boolean } {
  if (files.length !== tracks.length) return { count: false, durations: false };
  const fileDurations = files.map((facts) => facts.audio?.durationMs ?? null);
  if (fileDurations.some((value) => value === null) || tracks.some((value) => value === null)) {
    return { count: true, durations: false };
  }
  const left = [...(fileDurations as number[])].sort((a, b) => a - b);
  const right = [...(tracks as number[])].sort((a, b) => a - b);
  return {
    count: true,
    durations: left.every(
      (value, index) => Math.abs(value - (right[index] ?? 0)) <= toleranceMs,
    ),
  };
}

interface Budget {
  remaining: number;
}

async function musicGroupMatch(
  group: readonly FileFacts[],
  options: IdentifyOptions,
  budget: Budget,
): Promise<GroupMatch> {  const first = group[0];
  if (first === undefined || first.folder === null) {
    return { confidence: "unmatched", rung: null, subject: null, reason: "empty-group" };
  }
  const folder = first.folder;
  const relativeAlbum = relativeAlbumOf(options.root, first.file.path);

  const external = group
    .map((facts) => options.external?.get(facts.file.path))
    .filter((match): match is ExternalMatch => match !== undefined);
  if (external.length > 0) {
    const ids = new Set(external.map((match) => match.subject.id));
    if (ids.size > 1) {
      return {
        confidence: "unmatched",
        rung: null,
        subject: null,
        reason: "external-disagreement",
      };
    }
    const match = external[0];
    if (match === undefined) {
      return { confidence: "unmatched", rung: null, subject: null, reason: "external-disagreement" };
    }
    return {
      confidence: "confirmed",
      rung: 1,
      subject: match.subject,
      reason: match.reason,
    };
  }

  const tagged = group
    .map((facts) => musicBrainzIds(facts.tags))
    .find((ids) => ids.release !== null);
  if (tagged?.release !== undefined && tagged.release !== null) {
    return {
      confidence: "confirmed",
      rung: 1,
      subject: musicSubject(folder, relativeAlbum, tagged.release, first.tags.ALBUM ?? folder.album),
      reason: "musicbrainz-release-id",
    };
  }

  let confirmed: GroupMatch | null = null;
  let confirmedCount = 0;
  let countOnly = false;
  if (
    options.lookup !== undefined &&
    budget.remaining > 0 &&
    folder.album !== null &&
    folder.albumArtist !== null
  ) {
    // A provider that is rate-limited or awake at 3 a.m. answers this call with
    // an error, and a library of a few hundred albums reaches that limit by
    // design. It is one album's rung that is unavailable, not the scan: the
    // lower rungs already have an answer, and failing the walk would throw away
    // everything already recorded to report something the operator cannot act
    // on any faster than waiting.
    const hits = await options.lookup
      .search({
        artist: folder.albumArtist,
        album: folder.album,
        limit: options.lookupCandidates,
      })
      .catch(() => []);
    for (const hit of hits.slice(0, options.lookupCandidates)) {
      if (budget.remaining <= 0) break;
      budget.remaining -= 1;
      let tracks;
      try {
        tracks = await options.lookup.tracks(hit.id);
      } catch {
        continue;
      }
      if (tracks === null) continue;
      const comparison = compareDurations(
        group,
        tracks.durationsMs,
        options.trackDurationToleranceMs,
      );
      if (comparison.count && comparison.durations) {
        confirmedCount += 1;
        confirmed ??= {
          confidence: "confirmed",
          rung: 4,
          subject: {
            kind: "release",
            id: hit.id,
            name: displaySafe(tracks.title),
          },
          reason: "track-count-and-durations",
        };
      } else if (comparison.count) {
        countOnly = true;
      }
    }
  }

  if (confirmed !== null) {
    return confirmedCount === 1
      ? confirmed
      : {
          confidence: "unmatched",
          rung: null,
          subject: null,
          reason: "ambiguous-release-match",
        };
  }
  if (countOnly) {
    return {
      confidence: "possible",
      rung: 4,
      subject: musicSubject(folder, relativeAlbum, null, folder.album),
      reason: "track-count-only",
    };
  }

  if (options.fingerprintEnabled && options.fingerprint !== undefined) {
    const fingerprint = await options.fingerprint(
      group.map((facts) => facts.file.path),
      options.signal,
    );
    if (fingerprint.subject !== null) {
      return {
        confidence: fingerprint.confidence,
        rung: fingerprint.rung,
        subject: fingerprint.subject,
        reason: fingerprint.reason,
      };
    }
    // Only "no match" falls through to the weaker folder signal. An
    // unavailable rung is named by the scan, never hidden behind rung 3.
    if (fingerprint.reason !== "fingerprint-no-match") {
      return {
        confidence: "unmatched",
        rung: null,
        subject: null,
        reason: fingerprint.reason,
      };
    }
  }

  if (folder.album !== null && folder.albumArtist !== null) {
    return {
      confidence: "possible",
      rung: 3,
      subject: musicSubject(folder, relativeAlbum, null, folder.album),
      reason: "folder-shape",
    };
  }

  return {
    confidence: "unmatched",
    rung: null,
    subject: null,
    reason: folder.album === null ? "no-album-folder" : "no-album-artist",
  };
}

/**
 * A series directory: the folder a show's episodes and `tvshow.nfo` live in.
 *
 * Kodi and Jellyfin both put the show at `Show (Year)/` and the episodes below
 * `Season 01/`. A file's own directory is therefore either the series or its
 * season, and the NFO is the one file that says which — so the walk asks for the
 * NFO first and only falls back to the shape when there is none.
 */
interface TvSeriesContext {
  readonly directory: string;
  readonly nfo: NfoFacts | null;
  readonly folderTitle: string;
}

const SEASON_FOLDER = /^(?:season|series|s)[\s._-]*\d{1,4}$/i;
const SPECIALS_FOLDER = /^specials$/i;

function looksLikeSeasonFolder(name: string): boolean {
  return SEASON_FOLDER.test(name) || SPECIALS_FOLDER.test(name);
}

function withinRoot(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

async function tvSeriesContext(
  file: string,
  root: string,
  cache: Map<string, NfoFacts | null>,
  onRefusal?: (refusal: IdentifyRefusal) => void,
): Promise<TvSeriesContext> {
  const start = path.dirname(file);
  const candidates: string[] = [];
  let directory = start;
  for (let depth = 0; depth < 4 && withinRoot(root, directory); depth += 1) {
    candidates.push(directory);
    if (directory === root) break;
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }

  // A `tvshow.nfo` is proof; the first directory that has one is the series.
  for (const candidate of candidates) {
    const nfoPath = path.join(candidate, "tvshow.nfo");
    if (!cache.has(nfoPath)) {
      cache.set(
        nfoPath,
        await readNfo(nfoPath, (refusal) => onRefusal?.({ kind: "nfo", ...refusal })),
      );
    }
    const nfo = cache.get(nfoPath) ?? null;
    if (nfo !== null) {
      return { directory: candidate, nfo, folderTitle: path.basename(candidate) };
    }
  }

  // No NFO: a season folder means its parent is the show; anything else is the
  // show itself, which is the flat `Show/S01E02.mkv` shape.
  const seriesDir =
    candidates.length > 1 && looksLikeSeasonFolder(path.basename(start))
      ? (candidates[1] as string)
      : start;
  return { directory: seriesDir, nfo: null, folderTitle: path.basename(seriesDir) };
}

function seriesKeyOf(context: TvSeriesContext, seriesTitle: string): string {
  const nfo = context.nfo;
  if (nfo?.tmdbId !== null && nfo?.tmdbId !== undefined) return `tmdb:${nfo.tmdbId}`;
  if (nfo?.tvdbId !== null && nfo?.tvdbId !== undefined) return `tvdb:${nfo.tvdbId}`;
  if (nfo?.imdbId !== null && nfo?.imdbId !== undefined) return `imdb:${nfo.imdbId}`;
  return `folder:${asciiSlug(seriesTitle || context.folderTitle)}`;
}

function episodeCoordinates(facts: TvNameFacts): string | null {
  return tvCoordinatesFromFacts(facts);
}

async function identifyTvFile(
  file: WalkedFile,
  options: IdentifyOptions,
  cache: Map<string, NfoFacts | null>,
): Promise<IdentifiedFile> {
  const context = await tvSeriesContext(file.path, options.root, cache, options.onRefusal);
  const nfoTitle = context.nfo?.title ?? "";
  const facts = tvNameFacts(file.path, nfoTitle.length > 0 ? nfoTitle : context.folderTitle);
  const seriesTitle = displaySafe(nfoTitle.length > 0 ? nfoTitle : facts.seriesTitle);
  const coordinates = episodeCoordinates(facts);
  const rating = rateTv(facts, file.stat.size, options.rater);
  const base = {
    file,
    facts: {
      tags: {},
      audio: null,
      quality: rating.quality,
      components: rating.components,
      revision: null,
      template: tvTemplateValues(facts, rating, file.path, context.nfo?.year ?? null),
    } satisfies ScanFacts,
  };

  if (coordinates === null) {
    return {
      ...base,
      confidence: "unmatched" as const,
      rung: null,
      subject: null,
      action: "none" as const,
      reason: "tv-episode-coordinates-missing",
    };
  }

  // A provider id in the show's own NFO is an identity; coordinates plus a
  // folder name are a shape. Both are importable, and the confidence says
  // which one a person is looking at.
  const confirmed = context.nfo !== null && /^(tmdb|tvdb|imdb):/.test(seriesKeyOf(context, seriesTitle));
  return {
    ...base,
    confidence: confirmed ? ("confirmed" as const) : ("possible" as const),
    rung: confirmed ? 1 : 3,
    subject: {
      kind: "episode",
      id: `${seriesKeyOf(context, seriesTitle)}:${coordinates}`,
      name: seriesTitle.length > 0 ? seriesTitle : context.folderTitle,
    },
    action: "adopt" as const,
    reason: confirmed ? "tvshow-nfo" : "folder-shape",
  };
}

async function identifyTvFiles(
  files: readonly WalkedFile[],
  options: IdentifyOptions,
): Promise<readonly IdentifiedFile[]> {
  const cache = new Map<string, NfoFacts | null>();
  const identified: IdentifiedFile[] = [];
  for (const file of files) {
    await options.pause?.();
    identified.push(await identifyTvFile(file, options, cache));
  }
  return identified;
}

/**
 * Identify every walked file. The returned items are in walk order and carry
 * the facts an adopt or organise will replay: what was approved is what runs.
 */
export async function identifyFiles(
  files: readonly WalkedFile[],
  options: IdentifyOptions,
): Promise<readonly IdentifiedFile[]> {
  const requestedMediaType: unknown = options.mediaType;
  if (!isMediaType(requestedMediaType)) {
    const shown =
      typeof requestedMediaType === "string"
        ? requestedMediaType
        : JSON.stringify(requestedMediaType) ?? typeof requestedMediaType;
    throw new TypeError(`unknown media type: ${shown}`);
  }

  if (options.mediaType === "tv") {
    return identifyTvFiles(files, options);
  }

  // Bounded, not `Promise.all`: a collection is tens of thousands of files, and
  // opening every one at once is what pinned a 512 MB container and three cores
  // on a 46k-file scan.
  const facts = await mapBounded(
    files,
    options.readConcurrency ?? CONFIG.library.readConcurrency.default,
    async (file) => {
      await options.pause?.();
      return factsOf(file, options.root, options.mediaType, options.rater, options.onRefusal);
    },
    );

  if (options.mediaType === "movie") {
    return facts.map((entry) => {
      const match = movieMatch(entry, options);
      return {
        file: entry.file,
        facts: factsOfFile(entry, null),
        confidence: match.confidence,
        rung: match.rung,
        subject: match.subject,
        action: match.confidence === "unmatched" ? "none" : "adopt",
        reason: match.reason,
      };
    });
  }

  const groups = groupByAlbum(facts);
  const budget = options.lookupBudget;
  const groupMatches = new Map<string, { match: GroupMatch; count: number }>();
  for (const [key, group] of groups) {
    const match = await musicGroupMatch(group, options, budget);
    groupMatches.set(key, { match, count: group.length });
  }

  return facts.map((entry) => {
    const key = albumFolderOf(entry.file.path);
    const found = groupMatches.get(key);
    const match: GroupMatch = found?.match ?? {
      confidence: "unmatched",
      rung: null,
      subject: null,
      reason: "no-group-match",
    };
    return {
      file: entry.file,
      facts: factsOfFile(entry, found?.count ?? null),
      confidence: match.confidence,
      rung: match.rung,
      subject: match.subject,
      action: match.confidence === "unmatched" ? "none" : "adopt",
      reason: match.reason,
    };
  });
}

/** The album key a file belongs to, exported so the scan can group warnings. */
export function albumKeyOf(file: string): string {
  return foldKey(albumFolderOf(file));
}

/**
 * A provider is optional: a scan with no metadata configured still runs rungs
 * 1–3 and names rung 4 in its warnings. The type is re-exported so a caller can
 * see the seam without importing the metadata package directly.
 */
export type ScanMetadataProvider = MetadataProvider;
