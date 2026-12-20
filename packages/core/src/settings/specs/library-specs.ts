/** The hidden Lidarr import leaves owned by settings rather than config. */

import type { SettingSpecEntry } from "./spec-types.js";

export const LIBRARY_IMPORT_SPECS: Readonly<Record<string, SettingSpecEntry>> = {
  "library.lidarr_url": {
    kind: "text",
    group: "migration",
    scope: "music",
    hidden: true,
    allowEmpty: true,
    help:
      "Base URL of a running Lidarr, e.g. http://lidarr:8686. Edited on Scan & import. When set " +
      "with an API key, the scan reads Lidarr's own track-file record over its API as a " +
      "confirmed identity source. Read-only; it never modifies Lidarr or opens its database.",
  },
  "library.lidarr_api_key": {
    kind: "text",
    group: "migration",
    scope: "music",
    hidden: true,
    allowEmpty: true,
    writeOnly: true,
    help:
      "Lidarr API key (Settings → General → Security). Stored write-only: the scan can read " +
      "it, and no list or log response returns it.",
  },
  "library.lidarr_concurrency": {
    kind: "integer",
    group: "migration",
    scope: "music",
    hidden: true,
    min: 1,
    max: 8,
    unit: "count",
    help: "Lidarr reads in flight at once. One artist's albums and files are two requests.",
  },
  "library.lidarr_max_artists": {
    kind: "integer",
    group: "migration",
    scope: "music",
    hidden: true,
    min: 1,
    max: 10_000,
    unit: "count",
    help: "Most artists one scan reads from Lidarr before it stops and says so.",
  },
};
