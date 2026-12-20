/**
 * Jellyfin/Emby request shapes: routes, query parameters and bodies.
 *
 * A builder owns one operation's wire shape and its input refusal, so the client
 * facade and the browsing modules cannot drift apart about parameter casing,
 * page fields or the Items API's page ceiling. Messages name the operation or
 * the field, never the URL or the key.
 */

import { IntegrationError } from "../errors.js";
import type { MediaPlaylistCreateInput } from "../media-server.js";

/** Jellyfin accepts a comma list; 100 ids keeps the query string well under a proxy limit. */
export const PLAYLIST_CHUNK = 100;

const ITEM_FIELDS = "Path,ProviderIds,DateCreated,Type";

export function requiredId(value: string, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new IntegrationError("invalid", `a ${field} is required`);
  }
  return value.trim();
}

export function chunksOf<T>(values: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    out.push(values.slice(index, index + size));
  }
  return out;
}

export function boundedLimit(limit: number, maxSearchLimit: number): number {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new IntegrationError("invalid", "limit must be a positive integer");
  }
  return Math.min(limit, maxSearchLimit);
}

export function searchRequest(term: string, limit: number, maxSearchLimit: number): string {
  if (typeof term !== "string" || term.trim().length === 0) {
    throw new IntegrationError("invalid", "a search term is required");
  }
  const params = new URLSearchParams({
    Recursive: "true",
    SearchTerm: term.trim(),
    Limit: String(boundedLimit(limit, maxSearchLimit)),
    Fields: ITEM_FIELDS,
  });
  return `/Items?${params.toString()}`;
}

export function itemRequest(id: string): string {
  if (typeof id !== "string" || id.trim().length === 0) {
    throw new IntegrationError("invalid", "an item id is required");
  }
  const params = new URLSearchParams({
    Ids: id.trim(),
    Recursive: "true",
    Limit: "1",
    Fields: ITEM_FIELDS,
  });
  return `/Items?${params.toString()}`;
}

export function recentlyAddedRequest(limit: number, maxSearchLimit: number): string {
  const params = new URLSearchParams({
    SortBy: "DateCreated",
    SortOrder: "Descending",
    IncludeItemTypes: "Movie,Episode,Audio",
    Recursive: "true",
    Limit: String(boundedLimit(limit, maxSearchLimit)),
    Fields: ITEM_FIELDS,
  });
  return `/Items?${params.toString()}`;
}

export function favouritesRequest(userId: string, startIndex: number, pageSize: number): string {
  const params = new URLSearchParams({
    UserId: userId.trim(),
    IsFavorite: "true",
    Recursive: "true",
    IncludeItemTypes: "Audio,MusicAlbum,MusicArtist,Movie,Series",
    Fields: ITEM_FIELDS,
    SortBy: "SortName",
    SortOrder: "Ascending",
    StartIndex: String(startIndex),
    Limit: String(pageSize),
    EnableTotalRecordCount: "true",
  });
  return `/Items?${params.toString()}`;
}

export function playlistListRequest(
  userId: string,
  startIndex: number,
  pageSize: number,
): string {
  const params = new URLSearchParams({
    IncludeItemTypes: "Playlist",
    Recursive: "true",
    UserId: userId,
    Fields: "Path,MediaType,ChildCount",
    StartIndex: String(startIndex),
    Limit: String(pageSize),
    EnableTotalRecordCount: "true",
  });
  return `/Items?${params.toString()}`;
}

export function playlistEntriesRequest(
  playlistId: string,
  userId: string,
  startIndex: number,
  pageSize: number,
): string {
  const params = new URLSearchParams({
    UserId: userId,
    Fields: "Path",
    StartIndex: String(startIndex),
    Limit: String(pageSize),
    EnableTotalRecordCount: "true",
  });
  return `/Playlists/${encodeURIComponent(playlistId)}/Items?${params.toString()}`;
}

export function playlistCreateBody(userId: string, input: MediaPlaylistCreateInput): string {
  const name = input.name.trim();
  if (name.length === 0) throw new IntegrationError("invalid", "a playlist name is required");
  return JSON.stringify({
    Name: name,
    Ids: [],
    UserId: userId,
    MediaType: input.mediaType === "audio" ? "Audio" : "Video",
    IsPublic: input.isPublic,
  });
}

export function addPlaylistItemsRoute(
  playlistId: string,
  userId: string,
  chunk: readonly string[],
): string {
  const params = new URLSearchParams({ ids: chunk.join(","), userId });
  return `/Playlists/${encodeURIComponent(playlistId)}/Items?${params.toString()}`;
}

export function removePlaylistItemsRoute(playlistId: string, chunk: readonly string[]): string {
  const params = new URLSearchParams({ entryIds: chunk.join(",") });
  return `/Playlists/${encodeURIComponent(playlistId)}/Items?${params.toString()}`;
}

export function playlistDeleteRoute(playlistId: string): string {
  return `/Items/${encodeURIComponent(playlistId)}`;
}

export function albumSearchRequest(
  userId: string,
  term: string,
  maxSearchLimit: number,
): string {
  const params = new URLSearchParams({
    IncludeItemTypes: "MusicAlbum",
    Recursive: "true",
    SearchTerm: term,
    UserId: userId,
    Fields: "Path,ProviderIds",
    Limit: String(maxSearchLimit),
    EnableTotalRecordCount: "false",
  });
  return `/Items?${params.toString()}`;
}

export function albumTracksRequest(
  albumId: string,
  userId: string,
  startIndex: number,
  pageSize: number,
): string {
  const params = new URLSearchParams({
    ParentId: albumId,
    Recursive: "true",
    IncludeItemTypes: "Audio",
    UserId: userId,
    Fields: "Path",
    StartIndex: String(startIndex),
    Limit: String(pageSize),
    EnableTotalRecordCount: "true",
  });
  return `/Items?${params.toString()}`;
}
