/**
 * A media server's libraries, read as folders rather than as items.
 *
 * The server already knows where music lives. Asking it is the difference between
 * a wizard that shows a person two free-text boxes and a wizard that says "your
 * Jellyfin has Music at /media/music — use that?". Nothing here writes anything:
 * it translates a payload into `MediaLibrary` rows and guesses which of our three
 * media types each one holds, and the caller decides whether to act on the guess.
 *
 * Two endpoints exist for this and they disagree about shape:
 *
 * - `/Library/VirtualFolders` — an **array** of `{Name, CollectionType, Locations}`
 *   with `LibraryOptions.PathInfos` as a second home for the same paths.
 * - `/Library/MediaFolders` — `{Items: [{Name, CollectionType, ItemId}]}` with **no
 *   paths at all**; useful for names, useless for a root.
 *
 * Both are accepted so one parser covers a build that answers only one of them,
 * and both are read defensively: a field that is not the shape we expect is
 * absent, never a throw. A media server is a stranger's process on a network, and
 * a payload we cannot read is "no libraries", not a crash in the wizard.
 */

import type { MediaType } from "../domain.js";
import { isRecord } from "../json.js";
import { MEDIA_LEAF } from "../media/leaves.js";
import { mediaSettingKey } from "../settings/media-indexers.js";

export interface MediaLibrary {
  /** The server's own id for the folder, when it sends one. */
  readonly id?: string;
  readonly name: string;
  /**
   * Jellyfin's `CollectionType`, lower-cased: `movies`, `tvshows`, `music`,
   * `musicvideos`, `boxsets`, `homevideos`, `mixed`. Empty string when absent,
   * which is what a mixed library looks like.
   */
  readonly collectionType: string;
  /** Server-side paths. Empty when the endpoint that answered carries none. */
  readonly locations: readonly string[];
  /**
   * The media type this library looks like, or null when it is mixed, unknown, or
   * a kind we do not have (`boxsets`, `homevideos`).
   *
   * **A suggestion, never a decision.** A person may have named a library
   * "Music" and pointed it at a folder of concert films, and only they know.
   */
  readonly mediaType: MediaType | null;
}

/** Jellyfin's collection types, mapped onto the three media types we place. */
const COLLECTION_TYPE_MAP: Readonly<Record<string, MediaType>> = {
  music: "music",
  movies: "movie",
  movie: "movie",
  tvshows: "tv",
  tvshow: "tv",
  tv: "tv",
};

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

/** Paths from `Locations`, then from `LibraryOptions.PathInfos[].Path`, deduped. */
function locationsOf(entry: Record<string, unknown>): string[] {
  const found: string[] = [];
  const push = (value: unknown): void => {
    const path = text(value);
    if (path !== undefined && !found.includes(path)) found.push(path);
  };
  if (Array.isArray(entry.Locations)) for (const value of entry.Locations) push(value);
  const options = isRecord(entry.LibraryOptions) ? entry.LibraryOptions : null;
  if (options !== null && Array.isArray(options.PathInfos)) {
    for (const info of options.PathInfos) {
      if (isRecord(info)) push(info.Path);
    }
  }
  return found;
}

function libraryOf(entry: unknown): MediaLibrary | null {
  if (!isRecord(entry)) return null;
  const name = text(entry.Name);
  if (name === undefined) return null;
  const collectionType = (text(entry.CollectionType) ?? "").toLowerCase();
  const id = text(entry.ItemId);
  return {
    ...(id === undefined ? {} : { id }),
    name,
    collectionType,
    locations: locationsOf(entry),
    mediaType: COLLECTION_TYPE_MAP[collectionType] ?? null,
  };
}

/**
 * Every library in either payload shape.
 *
 * A bare array is `VirtualFolders`; an object with `Items` is `MediaFolders`. Any
 * other body is no libraries. Entries without a name are dropped rather than
 * invented, because a nameless row cannot be shown to a person or matched to one.
 */
export function mediaLibrariesOf(payload: unknown): readonly MediaLibrary[] {
  const raw = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.Items)
      ? payload.Items
      : [];
  const out: MediaLibrary[] = [];
  for (const entry of raw) {
    const library = libraryOf(entry);
    if (library !== null) out.push(library);
  }
  return out;
}

/**
 * One root per media type, from the libraries that carry a path.
 *
 * The first library that names a type wins; a second music library is not a
 * conflict the wizard can settle, so it is left for the report to show rather
 * than silently overwriting the first. A library with more than one location has
 * no single root either — the *first* is offered, and the caller shows the rest.
 */
export function suggestedRoots(
  libraries: readonly MediaLibrary[],
): readonly { key: string; mediaType: MediaType; path: string; library: string }[] {
  const seen = new Set<MediaType>();
  const out: { key: string; mediaType: MediaType; path: string; library: string }[] = [];
  for (const library of libraries) {
    if (library.mediaType === null || library.locations.length === 0) continue;
    if (seen.has(library.mediaType)) continue;
    const path = library.locations[0];
    if (path === undefined) continue;
    seen.add(library.mediaType);
    out.push({
      key: mediaSettingKey(library.mediaType, MEDIA_LEAF.libraryRootLeaf),
      mediaType: library.mediaType,
      path,
      library: library.name,
    });
  }
  return out;
}
