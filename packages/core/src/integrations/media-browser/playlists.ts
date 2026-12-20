/**
 * Playlist management and album resolution on the MediaBrowser API.
 *
 * Every operation names the Jellyfin owner explicitly because the product
 * scopes playlists per account. Removal names the playlist entry id, never the
 * track id: duplicate tracks are legal, so only the entry identifies one row.
 * `findAlbum` is a read: it resolves the album among search candidates by
 * release id first and by the portable folder path second, then lists its
 * tracks, and returns null rather than inventing a match.
 */

import { normalisePortablePath } from "../../text/index.js";
import { IntegrationError } from "../errors.js";
import type {
  MediaAlbumMatch,
  MediaAlbumQuery,
  MediaAlbumTrack,
  MediaPlaylist,
  MediaPlaylistCreateInput,
  MediaPlaylistEntry,
} from "../media-server.js";
import type { IntegrationHttp } from "../request.js";
import {
  createdPlaylistId,
  normaliseAlbumCandidate,
  normaliseAlbumTrack,
  normalisePlaylist,
  normalisePlaylistEntry,
  requireItems,
} from "./mapping.js";
import { collectPages, collectPagesOrNull } from "./pagination.js";
import {
  PLAYLIST_CHUNK,
  addPlaylistItemsRoute,
  albumSearchRequest,
  albumTracksRequest,
  chunksOf,
  playlistCreateBody,
  playlistDeleteRoute,
  playlistEntriesRequest,
  playlistListRequest,
  removePlaylistItemsRoute,
  requiredId,
} from "./requests.js";

export async function listPlaylists(
  http: IntegrationHttp,
  maxSearchLimit: number,
  userId: string,
): Promise<readonly MediaPlaylist[]> {
  const owner = requiredId(userId, "userId");
  return collectPages<MediaPlaylist>(
    async (startIndex, pageSize) => {
      const route = playlistListRequest(owner, startIndex, pageSize);
      const response = await http.request(route, "the playlist listing");
      const payload = http.readJson(response, "the playlist listing");
      const page = requireItems(payload, "the playlist listing did not contain an Items array");
      return {
        rows: page.items.length,
        total: page.total,
        entries: page.items.map(normalisePlaylist),
      };
    },
    { pageSize: () => maxSearchLimit },
  );
}

export async function readPlaylistEntries(
  http: IntegrationHttp,
  maxSearchLimit: number,
  playlistId: string,
  userId: string,
): Promise<readonly MediaPlaylistEntry[] | null> {
  const id = requiredId(playlistId, "playlistId");
  const owner = requiredId(userId, "userId");
  return collectPagesOrNull<MediaPlaylistEntry>(
    async (startIndex, pageSize) => {
      const route = playlistEntriesRequest(id, owner, startIndex, pageSize);
      const response = await http.request(route, "the playlist entries request", {
        allowNotFound: true,
      });
      if (response === null) return null;
      const payload = http.readJson(response, "the playlist entries response");
      const page = requireItems(
        payload,
        "the playlist entries response did not contain an Items array",
      );
      return {
        rows: page.items.length,
        total: page.total,
        entries: page.items.map(normalisePlaylistEntry),
      };
    },
    { pageSize: () => maxSearchLimit },
  );
}

export async function createPlaylist(
  http: IntegrationHttp,
  userId: string,
  input: MediaPlaylistCreateInput,
): Promise<{ readonly id: string }> {
  const owner = requiredId(userId, "userId");
  const body = playlistCreateBody(owner, input);
  const response = await http.request("/Playlists", "the playlist creation request", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
  const payload = http.readJson(response, "the playlist creation response");
  const id = createdPlaylistId(payload);
  if (id === undefined) {
    throw new IntegrationError("invalid", "the playlist creation response carried no playlist id");
  }
  return { id };
}

export async function addPlaylistItems(
  http: IntegrationHttp,
  playlistId: string,
  userId: string,
  itemIds: readonly string[],
): Promise<void> {
  const id = requiredId(playlistId, "playlistId");
  const owner = requiredId(userId, "userId");
  if (itemIds.length === 0) return;
  for (const chunk of chunksOf(itemIds, PLAYLIST_CHUNK)) {
    await http.request(addPlaylistItemsRoute(id, owner, chunk), "the add-to-playlist request", {
      method: "POST",
    });
  }
}

export async function removePlaylistItems(
  http: IntegrationHttp,
  playlistId: string,
  entryIds: readonly string[],
): Promise<void> {
  const id = requiredId(playlistId, "playlistId");
  if (entryIds.length === 0) return;
  for (const chunk of chunksOf(entryIds, PLAYLIST_CHUNK)) {
    await http.request(removePlaylistItemsRoute(id, chunk), "the remove-from-playlist request", {
      method: "DELETE",
    });
  }
}

export async function deletePlaylist(
  http: IntegrationHttp,
  playlistId: string,
  userId: string,
): Promise<void> {
  const id = requiredId(playlistId, "playlistId");
  requiredId(userId, "userId");
  await http.request(playlistDeleteRoute(id), "the playlist deletion request", {
    method: "DELETE",
    allowNotFound: true,
  });
}

export async function findAlbum(
  http: IntegrationHttp,
  maxSearchLimit: number,
  userId: string,
  query: MediaAlbumQuery,
): Promise<MediaAlbumMatch | null> {
  const owner = requiredId(userId, "userId");
  const term = query.title.trim();
  if (term.length === 0) return null;
  const route = albumSearchRequest(owner, term, maxSearchLimit);
  const response = await http.request(route, "the album search request");
  const payload = http.readJson(response, "the album search response");
  const page = requireItems(payload, "the album search response did not contain an Items array");
  const candidates = page.items.map(normaliseAlbumCandidate);
  if (candidates.length === 0) return null;

  const releaseIds = new Set(
    query.releaseIds
      .map((value) => value.trim().toLowerCase())
      .filter((value) => value.length > 0),
  );
  let match = candidates.find((candidate) => {
    const albumId = candidate.providerIds.musicbrainzalbum?.toLowerCase();
    return albumId !== undefined && releaseIds.has(albumId);
  });
  if (match === undefined && query.albumDirectory !== null) {
    const directory = normalisePortablePath(query.albumDirectory).replace(/^\/+/, "");
    if (directory.length > 0) {
      const suffix = `/${directory}`;
      match =
        candidates.find((candidate) => candidate.path !== null && normalisePortablePath(candidate.path).endsWith(suffix)) ??
        candidates.find(
          (candidate) =>
            candidate.path !== null &&
            normalisePortablePath(candidate.path).toLowerCase().endsWith(suffix.toLowerCase()),
        );
    }
  }
  if (match === undefined) return null;

  const tracks = await readAlbumTracks(http, maxSearchLimit, match.id, owner);
  return {
    albumId: match.id,
    name: match.name,
    path: match.path,
    providerIds: match.providerIds,
    tracks,
  };
}

export async function readAlbumTracks(
  http: IntegrationHttp,
  maxSearchLimit: number,
  albumId: string,
  userId: string,
): Promise<readonly MediaAlbumTrack[]> {
  return collectPages<MediaAlbumTrack>(
    async (startIndex, pageSize) => {
      const route = albumTracksRequest(albumId, userId, startIndex, pageSize);
      const response = await http.request(route, "the album tracks request");
      const payload = http.readJson(response, "the album tracks response");
      const page = requireItems(
        payload,
        "the album tracks response did not contain an Items array",
      );
      return {
        rows: page.items.length,
        total: page.total,
        entries: page.items.map(normaliseAlbumTrack),
      };
    },
    { pageSize: () => maxSearchLimit },
  );
}
