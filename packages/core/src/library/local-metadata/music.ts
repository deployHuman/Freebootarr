/**
 * Music local metadata: sidecar artwork plus the album tags of the first
 * readable track.
 */

import { promises as fs } from "node:fs";
import path from "node:path";

import { CONFIG } from "../../config/index.js";
import { readEmbeddedTags, tagReaderSupports } from "../tags.js";
import { collectArtwork, musicArtwork } from "./artwork.js";
import { emptyMusicMetadata } from "./merge.js";
import { createContext, listDirectory, resolveDirectory } from "./paths.js";
import type {
  DirectoryEntry,
  LocalMetadataOptions,
  LocalMetadataResult,
  LocalMetadataSource,
  LocalMusicMetadata,
} from "./types.js";

/**
 * Music has no NFO convention: the album facts live in the tracks' own tags.
 *
 * The first readable track speaks for the album, which is the same assumption
 * every other album-level answer makes (`ALBUM` and `ALBUMARTIST` are album
 * tags that each track repeats). Reading it here rather than in the caller is
 * what lets a music title reach `local` at all: without a title and a year the
 * state can only ever be `partial`, so every album was re-read on every refresh
 * and none of them was ever finished.
 */
function yearOfTag(value: string | undefined): number | null {
  if (value === undefined) return null;
  const match = /^(\d{4})/.exec(value.trim());
  if (match?.[1] === undefined) return null;
  const year = Number(match[1]);
  const spec = CONFIG.library.subjectYear;
  const floor = spec.min ?? 0;
  const ceiling = spec.max ?? 9_999;
  return Number.isInteger(year) && year >= floor && year <= ceiling ? year : null;
}

async function albumTagsOf(
  directory: string,
  entries: readonly DirectoryEntry[],
): Promise<{ readonly album: string | null; readonly albumArtist: string | null; readonly year: number | null }> {
  const tracks = entries
    .filter((entry) => tagReaderSupports(entry.name))
    // A handful is enough: the first readable track speaks for the album, and a
    // folder of unreadable files should not cost the whole directory.
    .slice(0, CONFIG.library.albumTracksRead.default);
  for (const track of tracks.sort((left, right) => (left.name < right.name ? -1 : 1))) {
    const file = path.join(directory, track.name);
    const size = await fs.stat(file).then((stat) => stat.size, () => null);
    if (size === null) continue;
    const tags = await readEmbeddedTags(file, size);
    if (tags === null) continue;
    const fields = tags.fields;
    const album = fields.ALBUM?.trim() ?? "";
    if (album.length === 0) continue;
    return {
      album,
      albumArtist: fields.ALBUMARTIST?.trim() ?? fields.ARTIST?.trim() ?? null,
      year: yearOfTag(fields.DATE ?? fields.YEAR ?? fields.ORIGINALDATE),
    };
  }
  return { album: null, albumArtist: null, year: null };
}
export async function readMusicLocalMetadata(
  albumDir: string,
  options?: LocalMetadataOptions,
): Promise<LocalMetadataResult<LocalMusicMetadata>> {
  const created = await createContext(options);
  if (!created.ok) {
    return {
      metadata: emptyMusicMetadata(),
      warnings: created.warnings,
    };
  }
  const { context } = created;

  const directory = await resolveDirectory(albumDir, context);
  if (directory === null) {
    return {
      metadata: emptyMusicMetadata(),
      warnings: context.warnings,
    };
  }
  const entries = await listDirectory(directory, context);
  if (entries === null) {
    return {
      metadata: emptyMusicMetadata(),
      warnings: context.warnings,
    };
  }

  const artwork = await collectArtwork(directory, entries, musicArtwork(), context);
  const tags = await albumTagsOf(directory, entries);
  const sources: LocalMetadataSource[] = [];
  if (artwork.length > 0) sources.push("sidecar");
  if (tags.album !== null) sources.push("embedded");
  return {
    metadata: {
      album: tags.album,
      albumArtist: tags.albumArtist,
      year: tags.year,
      artwork,
      sources,
    },
    warnings: context.warnings,
  };
}
