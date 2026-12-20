/** Per-type on/off, acquisition, library-root and edition-ranking switch specs. */

import type { SettingSpecEntry } from "./spec-types.js";

export const MEDIA_CONTROL_SPECS: Readonly<Record<string, SettingSpecEntry>> = {
  "media.music.enabled": {
    kind: "boolean",
    group: "media",
    scope: "music",
    help:
      "Run music discovery, search and import. Turning it off hides the music settings " +
      "scope and stops new work for the type; it never deletes rows.",
  },
  "media.movie.enabled": {
    kind: "boolean",
    group: "media",
    scope: "movie",
    help:
      "Run movie discovery, search and import. Turning it off hides the movie settings " +
      "scope and stops new work for the type; it never deletes rows.",
  },
  "media.tv.enabled": {
    kind: "boolean",
    group: "media",
    scope: "tv",
    help:
      "Run TV discovery, search and import. Turning it off hides the TV settings " +
      "scope and stops new work for the type; it never deletes rows.",
  },
  "media.music.acquire": {
    kind: "boolean",
    group: "media",
    scope: "music",
    help:
      "Pursue this type: discovery, wanted items and grabs. Off keeps scanning, " +
      "importing and the catalog working, and stops new pursuit.",
  },
  "media.movie.acquire": {
    kind: "boolean",
    group: "media",
    scope: "movie",
    help:
      "Pursue this type: discovery, wanted items and grabs. Off keeps scanning, " +
      "importing and the catalog working, and stops new pursuit.",
  },
  "media.tv.acquire": {
    kind: "boolean",
    group: "media",
    scope: "tv",
    help:
      "Pursue this type: discovery, wanted items and grabs. Off keeps scanning, " +
      "importing and the catalog working, and stops new pursuit.",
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
