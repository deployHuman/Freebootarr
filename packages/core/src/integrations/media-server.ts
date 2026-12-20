/**
 * The media-server port.
 *
 * Freebootarr stays a client of the media server. The server owns the library:
 * it decides what a file is, whether it is playable and when it was added. We
 * ask; we never write a library path, rename a file or delete an item through
 * this port. Library ownership stays with the import sequence and the files on
 * disk, which is what keeps two systems from disagreeing about a file neither
 * of them exclusively owns.
 *
 * The one write is a playlist: creating, filling or removing a playlist that
 * Freebootarr tracks. Library files stay untouched — the playlist engine only
 * names existing server item ids, and the adapter owns what that means per
 * product.
 *
 * Plex and Emby are future adapters of this interface, not variants behind an
 * `if`. The normalised `MediaItem` is intentionally smaller than any payload:
 * an adapter translates into it and the rest of the system never sees the
 * provider's shape.
 */

import type { MediaLibrary } from "./library-folders.js";
import type { MusicBrainzTenant } from "./musicbrainz-tenant.js";

export const MEDIA_ITEM_TYPES = [
  "movie",
  "episode",
  "audio",
  "series",
  "season",
  "boxset",
  "video",
  "other",
] as const;
export type MediaItemType = (typeof MEDIA_ITEM_TYPES)[number];

export interface MediaItem {
  readonly id: string;
  readonly name: string;
  readonly type: MediaItemType;
  readonly productionYear?: number;
  /** Server-side path, useful for correlation; never used to write. */
  readonly path?: string;
  /** Lower-cased provider names (`tmdb`, `imdb`, `musicbrainztrack`, …). */
  readonly providerIds: Readonly<Record<string, string>>;
  readonly dateCreated?: string;
}

/** A server-side account whose favourites the taste may read. */
export interface MediaServerUser {
  readonly id: string;
  readonly name: string;
  /** True when the server reports the account as an administrator. */
  readonly isAdministrator?: boolean;
}

export const MEDIA_PLAYLIST_MEDIA_TYPES = ["audio", "video"] as const;
export type MediaPlaylistMediaType = (typeof MEDIA_PLAYLIST_MEDIA_TYPES)[number];

/** One playlist as the server lists it. */
export interface MediaPlaylist {
  readonly id: string;
  readonly name: string;
  readonly mediaType: string | null;
  readonly itemCount: number | null;
  /** Server-side location when reported; an `.m3u` library file is not a managed playlist. */
  readonly path: string | null;
}

/**
 * One entry in a playlist. `entryId` is the playlist's own row id (Jellyfin's
 * PlaylistItemId): duplicate tracks are legal, so removal names the entry, not
 * the track.
 */
export interface MediaPlaylistEntry {
  readonly entryId: string;
  readonly itemId: string;
  readonly name: string | null;
  readonly path: string | null;
  readonly discNumber: number | null;
  readonly trackNumber: number | null;
}

export interface MediaPlaylistCreateInput {
  readonly name: string;
  readonly mediaType: MediaPlaylistMediaType;
  /** Public playlists are visible to every account; only the owner and editors may change them. */
  readonly isPublic: boolean;
}

/** What an adapter searches for when resolving an imported album to server items. */
export interface MediaAlbumQuery {
  readonly title: string;
  readonly artist: string | null;
  /** Album folder relative to the library root, e.g. `Artist/Album (Year)`. */
  readonly albumDirectory: string | null;
  /** Provider ids that identify the release, e.g. a MusicBrainz release id. */
  readonly releaseIds: readonly string[];
}

export interface MediaAlbumTrack {
  readonly itemId: string;
  readonly name: string | null;
  readonly path: string | null;
  readonly discNumber: number | null;
  readonly trackNumber: number | null;
}

export interface MediaAlbumMatch {
  readonly albumId: string;
  readonly name: string;
  readonly path: string | null;
  readonly providerIds: Readonly<Record<string, string>>;
  readonly tracks: readonly MediaAlbumTrack[];
}

/**
 * The playlist operations a media server adapter may support.
 *
 * Every operation names a user where the product scopes playlists per account:
 * a playlist belongs to an owner, so reads and writes carry the same resolved
 * owner the sync engine chose. A server that cannot express playlists leaves
 * the whole port absent and its capability false.
 */
export interface MediaPlaylistPort {
  list(userId: string): Promise<readonly MediaPlaylist[]>;
  /** Null when the playlist no longer exists on the server. */
  entries(playlistId: string, userId: string): Promise<readonly MediaPlaylistEntry[] | null>;
  create(userId: string, input: MediaPlaylistCreateInput): Promise<{ readonly id: string }>;
  addItems(playlistId: string, userId: string, itemIds: readonly string[]): Promise<void>;
  removeItems(playlistId: string, entryIds: readonly string[]): Promise<void>;
  deletePlaylist(playlistId: string, userId: string): Promise<void>;
  /** Resolve one album to its server id and tracks; null when the server does not hold it yet. */
  findAlbum(userId: string, query: MediaAlbumQuery): Promise<MediaAlbumMatch | null>;
}

export type MediaFavouriteKind =
  | "track"
  | "album"
  | "artist"
  | "movie"
  | "series";

/**
 * One item a person marked as a favourite.
 *
 * The heart is per user and per item. A music track is not a separate favourite
 * of its artist unless the person hearted the artist itself, so the adapter
 * carries the display facts a caller needs to resolve an id without inventing
 * one: the album artist for a track or album, the artist for an artist item,
 * and provider ids for a film or series. Which provider identifies a subject
 * is the candidate planner's decision, not the adapter's.
 */
export interface MediaFavourite {
  readonly id: string;
  readonly kind: MediaFavouriteKind;
  readonly name: string;
  readonly albumName?: string;
  readonly artistName?: string;
  readonly albumArtistName?: string;
  /** Lower-cased provider names (`musicbrainzartist`, `musicbrainzalbumartist`, …). */
  readonly providerIds: Readonly<Record<string, string>>;
}

export interface MediaServerPort {
  /**
   * Throws `IntegrationError` when the instance is unreachable or refuses the
   * credential; resolving means the server answered as itself.
   */
  test(): Promise<void>;
  /** Ask the server to rescan. The scan itself is asynchronous on the server. */
  refreshLibrary(): Promise<void>;
  search(term: string, limit: number): Promise<readonly MediaItem[]>;
  /** Null when the item is absent on a server that answered. */
  item(id: string): Promise<MediaItem | null>;
  /** Newest items of the media kinds we track, bounded by the caller. */
  recentlyAdded(limit: number): Promise<readonly MediaItem[]>;
  /**
   * The server's libraries, as folders.
   *
   * The one read on this port that is about **where** rather than **what**: a
   * media server already knows a person keeps music at `/media/music`, so asking
   * saves the wizard from making them type it. It is a suggestion source, not a
   * write path — placement still goes through config and the importer.
   *
   * Optional: a server that cannot enumerate its folders is still a server, and a
   * caller must treat its absence as "ask the person" rather than as a failure.
   */
  libraries?(): Promise<readonly MediaLibrary[]>;
  /**
   * The accounts this server can read user data for.
   *
   * Optional because a media server may expose libraries but not user
   * accounts. A caller must treat absence as "ask the operator" rather than as
   * an empty list.
   */
  users?(): Promise<readonly MediaServerUser[]>;
  /**
   * One user's favourites, bounded by the caller.
   *
   * Optional for the same reason as `users`: the heart is a Jellyfin/Emby user
   * datum, not a library fact every adapter can answer.
   */
  favourites?(userId: string, limit: number): Promise<readonly MediaFavourite[]>;
  /**
   * Playlist management, when the adapter supports it. Present on Jellyfin and
   * Emby; absent on servers whose playlist API differs (Plex is a later adapter).
   */
  playlists?: MediaPlaylistPort;
  /**
   * Whether this server also queries MusicBrainz, which shares our rate limit.
   *
   * Advisory: it resolves `unknown` rather than throwing when the server cannot
   * answer, and nothing calls it as a precondition for anything.
   */
  musicBrainzTenant?(): Promise<MusicBrainzTenant>;
}
