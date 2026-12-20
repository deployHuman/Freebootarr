/** Movie and TV metadata and artwork leaf specs. */

import type { SettingSpecEntry } from "./spec-types.js";

export const MEDIA_SCREEN_METADATA_SPECS: Readonly<Record<string, SettingSpecEntry>> = {
  "media.movie.metadata.mode": {
    kind: "enum",
    group: "metadata",
    scope: "movie",
    values: ["overwrite", "fill-missing"],
    help:
      "How canonical metadata replaces existing values during a metadata write: " +
      "overwrite (default, with backups and undo) or fill-missing.",
  },
  "media.movie.metadata.layout": {
    kind: "enum",
    group: "metadata",
    scope: "movie",
    values: ["kodi-jellyfin", "plex"],
    help:
      "Layout for the player reading the movie folder: kodi-jellyfin writes Kodi/XBMC, " +
      "Jellyfin and Emby compatible NFO and TMM/Jellyfin artwork names; plex writes " +
      "Plex NFO and folder-level poster/fanart/logo names.",
  },
  "media.movie.metadata.cast_images": {
    kind: "enum",
    group: "metadata",
    scope: "movie",
    values: ["local", "remote", "off"],
    help:
      "Where actor headshots in the film's NFO come from: local downloads the main cast's photos into a shared .actors folder at the movie library root and writes local paths (offline, no third-party requests; Jellyfin reads them when the path below matches its mount); remote writes TMDb image URLs; off leaves actor photos out.",
  },
  "media.movie.metadata.cast_images_path": {
    kind: "text",
    group: "metadata",
    scope: "movie",
    allowEmpty: true,
    format: "path",
    help:
      "Absolute path your media server sees for the movie library, for example /media/movies. Local headshot paths in the NFO start with it; blank writes this app's own path.",
  },
  "media.movie.metadata.nfo": {
    kind: "boolean",
    group: "metadata",
    scope: "movie",
    help: "Write the film's NFO sidecar when library metadata writes are enabled.",
  },
  "media.movie.metadata.json": {
    kind: "boolean",
    group: "metadata",
    scope: "movie",
    help: "Write the film's JSON metadata sidecar when library metadata writes are enabled.",
  },
  "media.movie.artwork.write": {
    kind: "boolean",
    group: "metadata",
    scope: "movie",
    help:
      "Write TMM/Jellyfin-named poster, fanart and logo artwork beside the film when library metadata writes are enabled.",
  },
  "media.tv.metadata.mode": {
    kind: "enum",
    group: "metadata",
    scope: "tv",
    values: ["overwrite", "fill-missing"],
    help:
      "How canonical metadata replaces existing values during a metadata write: " +
      "overwrite (default, with backups and undo) or fill-missing.",
  },
  "media.tv.metadata.layout": {
    kind: "enum",
    group: "metadata",
    scope: "tv",
    values: ["kodi-jellyfin", "plex"],
    help:
      "Layout for the player reading the TV library: kodi-jellyfin writes tvshow.nfo and " +
      "folder-level Kodi/Jellyfin artwork with season posters beside the series; plex " +
      "also writes per-episode NFOs and places season posters in each season folder.",
  },
  "media.tv.metadata.cast_images": {
    kind: "enum",
    group: "metadata",
    scope: "tv",
    values: ["local", "remote", "off"],
    help:
      "Where actor headshots in the series' NFO come from: local downloads the main cast's photos into a shared .actors folder at the TV library root and writes local paths (offline, no third-party requests; Jellyfin reads them when the path below matches its mount); remote writes TMDb image URLs; off leaves actor photos out.",
  },
  "media.tv.metadata.cast_images_path": {
    kind: "text",
    group: "metadata",
    scope: "tv",
    allowEmpty: true,
    format: "path",
    help:
      "Absolute path your media server sees for the TV library, for example /media/tv. Local headshot paths in the NFO start with it; blank writes this app's own path.",
  },
  "media.tv.metadata.nfo": {
    kind: "boolean",
    group: "metadata",
    scope: "tv",
    help: "Write the series' tvshow.nfo when library metadata writes are enabled.",
  },
  "media.tv.metadata.json": {
    kind: "boolean",
    group: "metadata",
    scope: "tv",
    help: "Write the series' JSON metadata sidecar when library metadata writes are enabled.",
  },
  "media.tv.artwork.write": {
    kind: "boolean",
    group: "metadata",
    scope: "tv",
    help:
      "Write poster, fanart, logo and season poster artwork beside the series when library metadata writes are enabled.",
  },
};
