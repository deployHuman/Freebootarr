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
import { asciiSlug, displaySafe } from "../text/names.js";
import {
  movieNameFacts,
  musicFolderFacts,
  readNfo,
  tmdbIdFromName,
} from "./name-facts.js";
import {
  movieTemplateValues,
  musicTemplateValues,
  rateMovie,
  rateMusic,
  type AdoptionRater,
} from "./rating.js";
import { readEmbeddedTags } from "./tags.js";
import type { WalkedFile } from "./walk.js";
import type { ScanFacts } from "./scan-types.js";
import type {
  FileFacts,
  GroupMatch,
  IdentifiedFile,
  IdentifyOptions,
  IdentifyRefusal,
} from "./identify-types.js";
import { albumFolderOf, musicGroupMatch } from "./identify-music.js";
import { identifyTvFiles } from "./identify-tv.js";

export {
  type ExternalMatch,
  type FingerprintAlbum,
  type FingerprintAlbumResult,
  type GroupMatch,
  type IdentifiedFile,
  type IdentifyOptions,
  type IdentifyRefusal,
} from "./identify-types.js";
export { albumFolderOf, albumKeyOf } from "./identify-music.js";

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

/**
 * A provider is optional: a scan with no metadata configured still runs rungs
 * 1–3 and names rung 4 in its warnings. The type is re-exported so a caller can
 * see the seam without importing the metadata package directly.
 */
export type ScanMetadataProvider = MetadataProvider;
