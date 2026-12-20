/** Online metadata credential and service leaf specs. */

import type { SettingSpecEntry } from "./spec-types.js";

export const LOOKUP_SPECS: Readonly<Record<string, SettingSpecEntry>> = {
  "lookups.tmdb_api_key": {
    kind: "text",
    group: "lookups",
    allowEmpty: true,
    writeOnly: true,
    hidden: true,
    help:
      "TMDb credential, from https://www.themoviedb.org/settings/api: either the API Key (v3 auth) or the " +
      "Read Access Token (v4). Stored write-only and encrypted at rest; replace it to change it, clear it to remove it.",
  },
  "lookups.omdb_api_key": {
    kind: "text",
    group: "lookups",
    allowEmpty: true,
    writeOnly: true,
    hidden: true,
    help: "Your optional OMDb key, from https://www.omdbapi.com/apikey.aspx. Stored write-only and encrypted at rest.",
  },
  "lookups.fanarttv_api_key": {
    kind: "text",
    group: "lookups",
    allowEmpty: true,
    writeOnly: true,
    hidden: true,
    help:
      "Optional Fanart.tv API key, from https://fanart.tv/get-an-api-key/. Adds banners, clearart, disc art, landscapes and extra logos to film and TV metadata writes. Stored write-only and encrypted at rest.",
  },
  "lookups.acoustid_api_key": {
    kind: "text",
    group: "lookups",
    allowEmpty: true,
    writeOnly: true,
    hidden: true,
    help:
      "AcoustID application key, from https://acoustid.org/new-application (free, needs a MusicBrainz account). " +
      "Stored write-only and encrypted at rest; the fingerprint rung stays off without it.",
  },
  "lookups.musicbrainz_base_url": {
    kind: "text",
    group: "lookups",
    allowEmpty: true,
    hidden: true,
    format: "url",
    help:
      "Base URL of a MusicBrainz-compatible web service. Blank uses https://musicbrainz.org/ws/2; " +
      "point it at a mirror or a local proxy when the official host is slow, and the resolver rebuilds the provider on save.",
  },
  "lookups.opensubtitles_api_key": {
    kind: "text",
    group: "lookups",
    allowEmpty: true,
    writeOnly: true,
    hidden: true,
    help:
      "OpenSubtitles.com application API key. Stored write-only and encrypted at rest; the subtitle lookup service stays unavailable without it.",
  },
  "lookups.opensubtitles_username": {
    kind: "text",
    group: "lookups",
    allowEmpty: true,
    hidden: true,
    help:
      "Optional OpenSubtitles.com account username. With a password it raises the daily download quota from the anonymous tier.",
  },
  "lookups.opensubtitles_password": {
    kind: "text",
    group: "lookups",
    allowEmpty: true,
    writeOnly: true,
    hidden: true,
    help:
      "Optional OpenSubtitles.com account password, paired with the username. Stored write-only and encrypted at rest.",
  },
};
