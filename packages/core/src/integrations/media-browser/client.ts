/**
 * The MediaBrowser client facade: the port object the integration store
 * constructs, holding the connection state and the playlist port binding.
 *
 * Request shapes, payload mapping and the Items API paging walk live in the
 * sibling modules; this class keeps the state the methods share (the base URL,
 * the family, the bounded page ceiling and the shared HTTP client) and
 * delegates. It never retries, never follows a redirect and never decides
 * whether a hit means "in the library".
 */

import { CONFIG } from "../../config/index.js";
import { IntegrationError } from "../errors.js";
import type { MediaLibrary } from "../library-folders.js";
import type {
  MediaFavourite,
  MediaItem,
  MediaPlaylistPort,
  MediaServerPort,
  MediaServerUser,
} from "../media-server.js";
import type { MusicBrainzTenant } from "../musicbrainz-tenant.js";
import { IntegrationHttp } from "../request.js";
import { normaliseBaseUrl } from "../url.js";
import { lookupItem, readFavourites, recentlyAddedItems, searchItems } from "./browse.js";
import { MEDIA_BROWSER_ITEMS_PAGE_CEILING, MEDIA_BROWSER_TIMEOUT_MS } from "./defaults.js";
import type { MediaBrowserClientOptions } from "./options.js";
import {
  addPlaylistItems,
  createPlaylist,
  deletePlaylist,
  findAlbum,
  listPlaylists,
  readPlaylistEntries,
  removePlaylistItems,
} from "./playlists.js";
import {
  readLibraries,
  readMusicBrainzTenant,
  readUsers,
  requestLibraryRefresh,
  testServer,
} from "./system.js";

export class MediaBrowserClient implements MediaServerPort {
  readonly baseUrl: string;
  readonly playlists: MediaPlaylistPort;

  private readonly family: "jellyfin" | "emby";
  private readonly maxSearchLimit: number;
  private readonly http: IntegrationHttp;

  constructor(options: MediaBrowserClientOptions) {
    this.baseUrl = normaliseBaseUrl(options.baseUrl);
    if (typeof options.apiKey !== "string" || options.apiKey.trim().length === 0) {
      throw new IntegrationError("invalid", "apiKey must be a non-empty string");
    }
    if (options.family !== "jellyfin" && options.family !== "emby") {
      throw new IntegrationError("invalid", "family must be jellyfin or emby");
    }
    this.family = options.family;
    const timeoutMs = options.timeoutMs ?? MEDIA_BROWSER_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new RangeError("timeoutMs must be a positive finite number");
    }
    this.maxSearchLimit = options.maxSearchLimit ?? MEDIA_BROWSER_ITEMS_PAGE_CEILING;
    if (!Number.isInteger(this.maxSearchLimit) || this.maxSearchLimit < 1) {
      throw new RangeError("maxSearchLimit must be a positive integer");
    }
    this.http = new IntegrationHttp({
      baseUrl: this.baseUrl,
      timeoutMs,
      maxBytes: options.maxBytes ?? CONFIG.http.maxJsonBytes.default,
      credential: "API key",
      headers: {
        Accept: "application/json",
        ...(options.family === "jellyfin"
          ? { Authorization: `MediaBrowser Token=${JSON.stringify(options.apiKey.trim())}` }
          : { "X-Emby-Token": options.apiKey.trim() }),
      },
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
    this.playlists = {
      list: (userId) => listPlaylists(this.http, this.maxSearchLimit, userId),
      entries: (playlistId, userId) =>
        readPlaylistEntries(this.http, this.maxSearchLimit, playlistId, userId),
      create: (userId, input) => createPlaylist(this.http, userId, input),
      addItems: (playlistId, userId, itemIds) =>
        addPlaylistItems(this.http, playlistId, userId, itemIds),
      removeItems: (playlistId, entryIds) =>
        removePlaylistItems(this.http, playlistId, entryIds),
      deletePlaylist: (playlistId, userId) => deletePlaylist(this.http, playlistId, userId),
      findAlbum: (userId, query) => findAlbum(this.http, this.maxSearchLimit, userId, query),
    };
  }

  async test(): Promise<void> {
    await testServer(this.http, this.family);
  }

  async refreshLibrary(): Promise<void> {
    await requestLibraryRefresh(this.http);
  }

  /**
   * Whether this server also queries MusicBrainz.
   *
   * Two reads: the installed plugins, and each library's own metadata fetchers
   * from `/Library/VirtualFolders`. Both are optional endpoints on some builds
   * and both need admin rights, so a failure of either is **unknown**, never
   * "no" — and it never fails the connection test, because a media server that
   * cannot enumerate its plugins is still a media server.
   */
  async musicBrainzTenant(): Promise<MusicBrainzTenant> {
    return readMusicBrainzTenant(this.http);
  }

  /**
   * The server's library folders, with their paths.
   *
   * Two endpoints, one answer, in the order worth trying. `/Library/VirtualFolders`
   * carries `Locations` and is what a modern Jellyfin and an Emby both answer;
   * `/Library/MediaFolders` exists on builds whose virtual-folder route is
   * restricted and carries names only, which is still worth showing a person even
   * though it cannot fill a root. A 404 on the first is a fallback, not a failure;
   * a refused key is a failure, because retrying the other route would report
   * "no libraries" for a server we are not allowed to read.
   */
  async libraries(): Promise<readonly MediaLibrary[]> {
    return readLibraries(this.http);
  }

  async search(term: string, limit: number): Promise<readonly MediaItem[]> {
    return searchItems(this.http, this.maxSearchLimit, term, limit);
  }

  async item(id: string): Promise<MediaItem | null> {
    return lookupItem(this.http, id);
  }

  async recentlyAdded(limit: number): Promise<readonly MediaItem[]> {
    return recentlyAddedItems(this.http, this.maxSearchLimit, limit);
  }

  async users(): Promise<readonly MediaServerUser[]> {
    return readUsers(this.http);
  }

  /**
   * One user's hearts across the media kinds this adapter understands.
   *
   * The caller's `limit` is the total this read may return. `TotalRecordCount`
   * is used when the server supplies it; a server that omits it is still
   * walked until a short page, so the bound does not depend on an optional
   * field being present. Episodes and seasons are not requested yet: a heart
   * on an episode names an episode, not the series a candidate would need.
   */
  async favourites(userId: string, limit: number): Promise<readonly MediaFavourite[]> {
    return readFavourites(this.http, this.maxSearchLimit, userId, limit);
  }
}
