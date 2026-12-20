import path from "node:path";

import type { MediaType } from "../../domain.js";
import type { WalkedFile } from "../walk.js";
import { AUDIO_EXTENSIONS, VIDEO } from "./media.js";

export function partition(
  files: readonly WalkedFile[],
  types: readonly MediaType[],
): Map<MediaType, WalkedFile[]> {
  const out = new Map<MediaType, WalkedFile[]>();
  for (const file of files) {
    const extension = path.extname(file.path).toLowerCase();
    let chosen: MediaType | null = null;
    if (AUDIO_EXTENSIONS.has(extension)) {
      if (types.includes("music")) chosen = "music";
    } else if (VIDEO.has(extension)) {
      if (types.includes("movie")) chosen = "movie";
      else if (types.includes("tv")) chosen = "tv";
    }
    if (chosen === null) continue;
    const list = out.get(chosen);
    if (list === undefined) out.set(chosen, [file]);
    else list.push(file);
  }
  return out;
}

/**
 * The files of one walk, cut into the units a scan identifies and records.
 *
 * A batch is a *write* and *progress* unit, not an identification unit. The
 * music rungs compare a whole album against a release — `compareDurations`
 * requires the same track count — so a fixed-count cut splits albums and turns
 * rung 4 into "no match" for whichever album straddles the boundary, and
 * records a partial `trackCount` besides. With a batch of 500 and a dozen files
 * per album that is roughly one album in forty.
 *
 * So a batch closes only **between** albums, and only once it has reached the
 * target size. An album larger than the size is its own batch: one album is the
 * smallest honest unit, and it is bounded by the largest album rather than by a
 * count. `keyOf` is null for media whose identification is per file, where a
 * plain count is the right cut.
 */
export function batchesOf(
  files: readonly WalkedFile[],
  size: number,
  keyOf: ((file: string) => string) | null,
): WalkedFile[][] {
  const width = Math.max(1, Math.floor(size));
  if (keyOf === null) {
    const out: WalkedFile[][] = [];
    for (let offset = 0; offset < files.length; offset += width) {
      out.push(files.slice(offset, offset + width));
    }
    return out;
  }

  const out: WalkedFile[][] = [];
  let current: WalkedFile[] = [];
  let currentKey: string | null = null;
  for (const file of files) {
    const key = keyOf(file.path);
    if (current.length >= width && key !== currentKey) {
      out.push(current);
      current = [];
    }
    current.push(file);
    currentKey = key;
  }
  if (current.length > 0) out.push(current);
  return out;
}
