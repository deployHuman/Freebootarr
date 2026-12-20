/** Per-type on/off, acquisition, library-root and edition-ranking switch specs. */

import type { SettingSpecEntry } from "./spec-types.js";

export const MEDIA_CONTROL_SPECS: Readonly<Record<string, SettingSpecEntry>> = {
  "media.music.enabled": {
    kind: "boolean",
    group: "media",
    scope: "music",
    help:
      "Turn the music media type on or off. Off hides the music settings scope and " +
      "filters it out of Library, Discover and Taste; new discovery runs, wanted items, " +
      "grabs and decision-backed imports are refused. Existing rows are never deleted.",
  },
  "media.movie.enabled": {
    kind: "boolean",
    group: "media",
    scope: "movie",
    help:
      "Turn the movie media type on or off. Off hides the movie settings scope and " +
      "filters it out of Library and Discover; new discovery runs, wanted items, grabs " +
      "and decision-backed imports are refused. Existing rows are never deleted.",
  },
  "media.tv.enabled": {
    kind: "boolean",
    group: "media",
    scope: "tv",
    help:
      "Turn the TV media type on or off. Off hides the TV settings scope and " +
      "filters it out of Library and Discover; new discovery runs, wanted items, grabs " +
      "and decision-backed imports are refused. Existing rows are never deleted.",
  },
  "media.music.discover": {
    kind: "boolean",
    group: "media",
    scope: "music",
    help:
      "Add newly released music to Wanted automatically on the music discovery schedule. " +
      "Off stops the scheduled job adding releases; manual discovery runs, wanted adds, " +
      "scanning, importing and Auto-download stay as they are.",
  },
  "media.music.acquire": {
    kind: "boolean",
    group: "media",
    scope: "music",
    help:
      "Download music automatically: search indexers for wanted music and send approved " +
      "releases to a download client. Off leaves wanted items saved for later and refuses " +
      "grabs; manual discovery, manual wanted adds, scanning, importing and the catalog " +
      "still work.",
  },
  "media.movie.acquire": {
    kind: "boolean",
    group: "media",
    scope: "movie",
    help:
      "Download movie releases automatically: search indexers for wanted films, send " +
      "approved releases to a download client and backfill policies into Wanted. Off " +
      "leaves wanted items saved for later, refuses grabs and pauses backfill; manual " +
      "wanted adds, scanning, importing and the catalog still work.",
  },
  "media.tv.acquire": {
    kind: "boolean",
    group: "media",
    scope: "tv",
    help:
      "Download TV releases automatically: search indexers for wanted shows and send " +
      "approved releases to a download client, including series tracking that adds missing " +
      "seasons and episodes. Off leaves wanted items saved for later, refuses grabs and " +
      "pauses series tracking; manual wanted adds, scanning, importing and the catalog " +
      "still work.",
  },
  "media.music.library_root": {
    kind: "path",
    group: "media",
    scope: "music",
    allowEmpty: true,
    help:
      "Where music files are placed. Choose a folder on a mounted volume; blank uses " +
      "import.library_root, which is what a single-collection install wants.",
  },
  "media.movie.library_root": {
    kind: "path",
    group: "media",
    scope: "movie",
    allowEmpty: true,
    help: "Where film files are placed. Choose a folder on a mounted volume; blank uses import.library_root.",
  },
  "media.tv.library_root": {
    kind: "path",
    group: "media",
    scope: "tv",
    allowEmpty: true,
    help: "Where TV files are placed. Choose a folder on a mounted volume; blank uses import.library_root.",
  },
  "media.music.edition_outranks_bitrate": {
    kind: "boolean",
    group: "media",
    scope: "music",
    help:
      "Let a strictly better edition (a remaster, a deluxe) replace a file at a higher " +
      "bitrate. Off is bitrate-first, which is what the quality ladder compares; on, the " +
      "edition component becomes the reason to replace, and only for music.",
  },
  "media.movie.edition_outranks_bitrate": {
    kind: "boolean",
    group: "media",
    scope: "movie",
    help:
      "Let a strictly better edition replace a file at a higher bitrate or resolution. " +
      "Off is quality-first: a director's cut at 1080p does not replace a theatrical remux.",
  },
  "media.tv.edition_outranks_bitrate": {
    kind: "boolean",
    group: "media",
    scope: "tv",
    help:
      "Let a strictly better edition replace a file at a higher bitrate or resolution. " +
      "Off is quality-first, which is almost always what a TV library wants.",
  },
};
