/**
 * Screen metadata readers for a movie file, an episode file and a series
 * directory.
 */

import path from "node:path";

import { collectArtwork, episodeArtwork, movieArtwork, seriesArtwork } from "./artwork.js";
import { emptyScreenMetadata, mergeScreenMetadata } from "./merge.js";
import { readNfoFrom } from "./nfo.js";
import { createContext, listDirectory, resolveDirectory, resolveInputFile } from "./paths.js";
import type { LocalMetadataOptions, LocalMetadataResult, LocalScreenMetadata } from "./types.js";

export async function readMovieLocalMetadata(
  file: string,
  options?: LocalMetadataOptions,
): Promise<LocalMetadataResult<LocalScreenMetadata>> {
  const created = await createContext(options);
  if (!created.ok) return { metadata: emptyScreenMetadata("movie"), warnings: created.warnings };
  const { context } = created;

  const input = await resolveInputFile(file, context);
  if (input === null) return { metadata: emptyScreenMetadata("movie"), warnings: context.warnings };
  const directory = await resolveDirectory(path.dirname(input), context);
  if (directory === null) return { metadata: emptyScreenMetadata("movie"), warnings: context.warnings };
  const entries = await listDirectory(directory, context);
  if (entries === null) return { metadata: emptyScreenMetadata("movie"), warnings: context.warnings };

  const stem = path.basename(input, path.extname(input));
  const nfo = await readNfoFrom(directory, entries, [`${stem}.nfo`, "movie.nfo"], context);
  const artwork = await collectArtwork(directory, entries, movieArtwork(stem), context);
  return { metadata: mergeScreenMetadata("movie", nfo, artwork), warnings: context.warnings };
}

export async function readEpisodeLocalMetadata(
  file: string,
  options?: LocalMetadataOptions,
): Promise<LocalMetadataResult<LocalScreenMetadata>> {
  const created = await createContext(options);
  if (!created.ok) return { metadata: emptyScreenMetadata("episode"), warnings: created.warnings };
  const { context } = created;

  const input = await resolveInputFile(file, context);
  if (input === null) return { metadata: emptyScreenMetadata("episode"), warnings: context.warnings };
  const directory = await resolveDirectory(path.dirname(input), context);
  if (directory === null) return { metadata: emptyScreenMetadata("episode"), warnings: context.warnings };
  const entries = await listDirectory(directory, context);
  if (entries === null) return { metadata: emptyScreenMetadata("episode"), warnings: context.warnings };

  const stem = path.basename(input, path.extname(input));
  const nfo = await readNfoFrom(directory, entries, [`${stem}.nfo`], context);
  // Only this episode's thumb: the series poster is not an episode image.
  const artwork = await collectArtwork(directory, entries, episodeArtwork(stem), context);
  return { metadata: mergeScreenMetadata("episode", nfo, artwork), warnings: context.warnings };
}

export async function readSeriesLocalMetadata(
  seriesDir: string,
  options?: LocalMetadataOptions,
): Promise<LocalMetadataResult<LocalScreenMetadata>> {
  const created = await createContext(options);
  if (!created.ok) return { metadata: emptyScreenMetadata("series"), warnings: created.warnings };
  const { context } = created;

  const directory = await resolveDirectory(seriesDir, context);
  if (directory === null) return { metadata: emptyScreenMetadata("series"), warnings: context.warnings };
  const entries = await listDirectory(directory, context);
  if (entries === null) return { metadata: emptyScreenMetadata("series"), warnings: context.warnings };

  const nfo = await readNfoFrom(directory, entries, ["tvshow.nfo"], context);
  const artwork = await collectArtwork(directory, entries, seriesArtwork(), context, true);
  return { metadata: mergeScreenMetadata("series", nfo, artwork), warnings: context.warnings };
}
