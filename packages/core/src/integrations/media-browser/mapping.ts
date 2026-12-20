/**
 * MediaBrowser payloads translated into the media-server port's shapes.
 *
 * Mapping is defensive: a payload that cannot be a port value is refused with
 * `IntegrationError("invalid", …)` rather than guessed into an empty object,
 * because an empty answer would be stored as a fact about the server. Optional
 * fields are left absent when the server omits them; absence is a value, not a
 * zero or an empty string.
 */

import { isRecord } from "../../json.js";
import { isNonBlankString } from "../../text/values.js";
import { IntegrationError } from "../errors.js";
import type {
  MediaAlbumTrack,
  MediaFavourite,
  MediaFavouriteKind,
  MediaItem,
  MediaItemType,
  MediaPlaylist,
  MediaPlaylistEntry,
  MediaServerUser,
} from "../media-server.js";

const TYPE_MAP: Readonly<Record<string, MediaItemType>> = {
  movie: "movie",
  episode: "episode",
  audio: "audio",
  series: "series",
  season: "season",
  boxset: "boxset",
  video: "video",
};

// Blank text is absent, but a non-blank value keeps its exact spelling.
function optionalText(value: unknown): string | undefined {
  return isNonBlankString(value) ? value : undefined;
}

function providerIds(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) return {};
  const ids: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string" && value.length > 0) ids[key.toLowerCase()] = value;
  }
  return ids;
}

/**
 * Validate the `Items` envelope and expose the raw rows beside its optional
 * `TotalRecordCount`. Each caller passes its own message so a refusal still
 * names the operation that answered.
 */
export function requireItems(
  payload: unknown,
  message: string,
): { readonly items: readonly unknown[]; readonly total: number | null } {
  if (!isRecord(payload) || !Array.isArray(payload.Items)) {
    throw new IntegrationError("invalid", message);
  }
  return {
    items: payload.Items,
    total: typeof payload.TotalRecordCount === "number" ? payload.TotalRecordCount : null,
  };
}

export function normaliseItem(value: unknown, index: number): MediaItem {
  if (!isRecord(value)) {
    throw new IntegrationError("invalid", `the response contained a non-object item at ${index}`);
  }
  const id = optionalText(value.Id);
  if (id === undefined) {
    throw new IntegrationError("invalid", `the response item at ${index} has no id`);
  }
  const name = optionalText(value.Name);
  if (name === undefined) {
    throw new IntegrationError("invalid", `the response item at ${index} has no name`);
  }

  const rawType = typeof value.Type === "string" ? value.Type.toLowerCase() : "";
  const year =
    typeof value.ProductionYear === "number" && Number.isInteger(value.ProductionYear)
      ? value.ProductionYear
      : undefined;
  const itemPath = optionalText(value.Path);
  const dateCreated = optionalText(value.DateCreated);

  return {
    id,
    name,
    type: TYPE_MAP[rawType] ?? "other",
    ...(year === undefined ? {} : { productionYear: year }),
    ...(itemPath === undefined ? {} : { path: itemPath }),
    providerIds: providerIds(value.ProviderIds),
    ...(dateCreated === undefined ? {} : { dateCreated }),
  };
}

export function normaliseItems(payload: unknown): MediaItem[] {
  const page = requireItems(payload, "the response did not contain an Items array");
  return page.items.map((entry, index) => normaliseItem(entry, index));
}

function firstString(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined;
  for (const entry of value) {
    if (typeof entry === "string" && entry.trim().length > 0) return entry.trim();
  }
  return undefined;
}

function firstPairName(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined;
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const name = optionalText(entry.Name);
    if (name !== undefined) return name;
  }
  return undefined;
}

function favouriteKind(value: unknown): MediaFavouriteKind | null {
  if (typeof value !== "string") return null;
  switch (value.toLowerCase()) {
    case "audio":
      return "track";
    case "musicalbum":
      return "album";
    case "musicartist":
      return "artist";
    case "movie":
      return "movie";
    case "series":
      return "series";
    default:
      return null;
  }
}

export function normaliseFavourite(value: unknown, index: number): MediaFavourite | null {
  if (!isRecord(value)) {
    throw new IntegrationError("invalid", `the favourites response contained a non-object item at ${index}`);
  }
  const kind = favouriteKind(value.Type);
  if (kind === null) return null;

  const id = optionalText(value.Id);
  if (id === undefined) {
    throw new IntegrationError("invalid", `the favourite at ${index} has no id`);
  }
  const name = optionalText(value.Name);
  if (name === undefined) {
    throw new IntegrationError("invalid", `the favourite at ${index} has no name`);
  }

  const albumName = optionalText(value.Album);
  const artistName =
    firstString(value.Artists) ?? firstPairName(value.ArtistItems);
  const albumArtistName = firstPairName(value.AlbumArtists);

  return {
    id,
    kind,
    name,
    ...(albumName === undefined ? {} : { albumName }),
    ...(artistName === undefined ? {} : { artistName }),
    ...(albumArtistName === undefined ? {} : { albumArtistName }),
    providerIds: providerIds(value.ProviderIds),
  };
}

export function normaliseFavourites(items: readonly unknown[]): MediaFavourite[] {
  const favourites: MediaFavourite[] = [];
  items.forEach((entry, index) => {
    const favourite = normaliseFavourite(entry, index);
    if (favourite !== null) favourites.push(favourite);
  });
  return favourites;
}

function nullableText(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function nullableInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

export function normalisePlaylist(value: unknown, index: number): MediaPlaylist {
  if (!isRecord(value)) {
    throw new IntegrationError("invalid", `the playlist listing contained a non-object entry at ${index}`);
  }
  const id = optionalText(value.Id);
  if (id === undefined) {
    throw new IntegrationError("invalid", `the playlist at ${index} has no id`);
  }
  return {
    id,
    name: optionalText(value.Name) ?? id,
    mediaType: nullableText(value.MediaType),
    itemCount: nullableInteger(value.ChildCount),
    path: nullableText(value.Path),
  };
}

export function normalisePlaylistEntry(value: unknown, index: number): MediaPlaylistEntry {
  if (!isRecord(value)) {
    throw new IntegrationError("invalid", `the playlist entry at ${index} is not an object`);
  }
  const itemId = optionalText(value.Id);
  if (itemId === undefined) {
    throw new IntegrationError("invalid", `the playlist entry at ${index} has no item id`);
  }
  return {
    entryId: optionalText(value.PlaylistItemId) ?? itemId,
    itemId,
    name: nullableText(value.Name),
    path: nullableText(value.Path),
    discNumber: nullableInteger(value.ParentIndexNumber),
    trackNumber: nullableInteger(value.IndexNumber),
  };
}

export function normaliseAlbumCandidate(value: unknown, index: number): {
  id: string;
  name: string;
  path: string | null;
  providerIds: Record<string, string>;
} {
  if (!isRecord(value)) {
    throw new IntegrationError("invalid", `the album search contained a non-object entry at ${index}`);
  }
  const id = optionalText(value.Id);
  if (id === undefined) {
    throw new IntegrationError("invalid", `the album search entry at ${index} has no id`);
  }
  return {
    id,
    name: optionalText(value.Name) ?? id,
    path: nullableText(value.Path),
    providerIds: providerIds(value.ProviderIds),
  };
}

export function normaliseAlbumTrack(value: unknown, index: number): MediaAlbumTrack {
  if (!isRecord(value)) {
    throw new IntegrationError("invalid", `the album track listing contained a non-object entry at ${index}`);
  }
  const itemId = optionalText(value.Id);
  if (itemId === undefined) {
    throw new IntegrationError("invalid", `the album track at ${index} has no id`);
  }
  return {
    itemId,
    name: nullableText(value.Name),
    path: nullableText(value.Path),
    discNumber: nullableInteger(value.ParentIndexNumber),
    trackNumber: nullableInteger(value.IndexNumber),
  };
}

export function createdPlaylistId(payload: unknown): string | undefined {
  return isRecord(payload) ? optionalText(payload.Id) : undefined;
}

export function normaliseUsers(payload: unknown): MediaServerUser[] {
  if (!Array.isArray(payload)) {
    throw new IntegrationError("invalid", "the user listing did not contain an array");
  }

  const users: MediaServerUser[] = [];
  payload.forEach((entry, index) => {
    if (!isRecord(entry)) {
      throw new IntegrationError("invalid", `the user listing contained a non-object entry at ${index}`);
    }
    const id = optionalText(entry.Id);
    if (id === undefined) {
      throw new IntegrationError("invalid", `the user at ${index} has no id`);
    }
    const policy = isRecord(entry.Policy) ? entry.Policy : null;
    const isAdministrator =
      policy !== null && typeof policy.IsAdministrator === "boolean"
        ? policy.IsAdministrator
        : undefined;
    users.push({
      id,
      name: optionalText(entry.Name) ?? id,
      ...(isAdministrator === undefined ? {} : { isAdministrator }),
    });
  });
  return users;
}
