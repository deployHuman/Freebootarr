/**
 * The series rungs of the identification ladder: a TV file is bound through
 * its series folder/NFO and its SxxEyy coordinates.
 */

import path from "node:path";

import { asciiSlug, displaySafe } from "../text/names.js";
import { readNfo, tvNameFacts, type NfoFacts, type TvNameFacts } from "./name-facts.js";
import { rateTv, tvTemplateValues } from "./rating.js";
import { tvCoordinatesFromFacts } from "./episodes.js";
import type { WalkedFile } from "./walk.js";
import type { ScanFacts } from "./scan-types.js";
import type { IdentifiedFile, IdentifyOptions, IdentifyRefusal } from "./identify-types.js";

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

export async function identifyTvFiles(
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
