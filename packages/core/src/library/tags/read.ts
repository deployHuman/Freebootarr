import path from "node:path";

import { readFlac } from "./flac.js";
import { readMp3 } from "./mp3.js";
import type { EmbeddedTags, TagRefusalCallback } from "./types.js";

/**
 * The tags and audio facts of one file, or null when this reader cannot say.
 * Extension decides the parser; a `.flac` that is not FLAC is `null`, not a
 * fallback guess.
 */
export async function readEmbeddedTags(
  file: string,
  sizeBytes: number,
  onRefusal?: TagRefusalCallback,
): Promise<EmbeddedTags | null> {
  const extension = path.extname(file).toLowerCase();
  try {
    if (extension === ".flac") return await readFlac(file, sizeBytes, onRefusal);
    if (extension === ".mp3") return await readMp3(file, sizeBytes, onRefusal);
    return null;
  } catch {
    return null;
  }
}

/** Whether this reader understands the container at all. */
export function tagReaderSupports(file: string): boolean {
  const extension = path.extname(file).toLowerCase();
  return extension === ".flac" || extension === ".mp3";
}

/** The MusicBrainz ids the ladder reads first, in the names the tags use. */
export function musicBrainzIds(tags: Readonly<Record<string, string>>): {
  readonly release: string | null;
  readonly releaseGroup: string | null;
  readonly artist: string | null;
  readonly albumArtist: string | null;
  readonly recording: string | null;
} {
  return {
    release: tags.MUSICBRAINZ_ALBUMID ?? null,
    releaseGroup: tags.MUSICBRAINZ_RELEASEGROUPID ?? null,
    artist: tags.MUSICBRAINZ_ARTISTID ?? null,
    albumArtist: tags.MUSICBRAINZ_ALBUMARTISTID ?? null,
    recording: tags.MUSICBRAINZ_TRACKID ?? null,
  };
}
