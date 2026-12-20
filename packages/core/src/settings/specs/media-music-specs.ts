/** Music's own quality, naming, metadata and artwork leaf specs. */

import type { SettingSpecEntry } from "./spec-types.js";
import { NAMING_TOKENS_HELP, QUALITY_CUTOFF_VALUES, QUALITY_PROFILE_VALUES } from "./spec-values.js";

export const MEDIA_MUSIC_SPECS: Readonly<Record<string, SettingSpecEntry>> = {
  "media.music.quality.profile": {
    kind: "enum",
    group: "media",
    scope: "music",
    values: QUALITY_PROFILE_VALUES.music,
    help:
      "Lowest quality rung accepted when a candidate is evaluated for this media type; " +
      "any admits every recognised rung. A lower candidate is rejected with quality_not_allowed. " +
      "quality.ceiling caps the highest accepted rung.",
  },
  "media.music.quality.ceiling": {
    kind: "enum",
    group: "media",
    scope: "music",
    values: QUALITY_PROFILE_VALUES.music,
    help:
      "Highest quality rung accepted when a candidate is evaluated for this media type; " +
      "any admits every recognised rung above the floor. A higher candidate is rejected " +
      "with quality_not_allowed.",
  },
  "media.music.quality.cutoff": {
    kind: "enum",
    group: "media",
    scope: "music",
    values: QUALITY_CUTOFF_VALUES.music,
    help:
      "Quality rung at which upgrades stop: once the imported file is at or above it, a " +
      "higher-quality replacement is refused with cutoff_met. none leaves no quality cutoff.",
  },
  "media.music.quality.upgrade_allowed": {
    kind: "boolean",
    group: "media",
    scope: "music",
    help:
      "Allow a strictly better release to replace an imported file of this media type. " +
      "Off keeps every existing file; import.allow_upgrades must also be on.",
  },
  "media.music.naming.template": {
    kind: "text",
    group: "media",
    scope: "music",
    help: `File name template for a music file. ${NAMING_TOKENS_HELP}`,
  },
  "media.music.naming.folder_template": {
    kind: "text",
    group: "media",
    scope: "music",
    allowEmpty: true,
    help: `Folder path under the library root for a music file; blank places it at the root. ${NAMING_TOKENS_HELP}`,
  },
  "media.music.metadata.mode": {
    kind: "enum",
    group: "metadata",
    scope: "music",
    values: ["overwrite", "fill-missing"],
    help:
      "How canonical metadata replaces existing values during an enrichment write: " +
      "overwrite (default, with backups and undo) or fill-missing.",
  },
  "media.music.metadata.nfo": {
    kind: "boolean",
    group: "metadata",
    scope: "music",
    help: "Write album.nfo into the album folder during music enrichment when library.write_metadata is enabled.",
  },
  "media.music.metadata.json": {
    kind: "boolean",
    group: "metadata",
    scope: "music",
    help: "Write album.json into the album folder during music enrichment when library.write_metadata is enabled.",
  },
  "media.music.metadata.tag_fields.basic": {
    kind: "boolean",
    group: "metadata",
    scope: "music",
    help: "Write basic music tags (title, artist, album, track/disc, date, genre, composer).",
  },
  "media.music.metadata.tag_fields.ids": {
    kind: "boolean",
    group: "metadata",
    scope: "music",
    help: "Write MusicBrainz ids into music tags.",
  },
  "media.music.metadata.tag_fields.release_details": {
    kind: "boolean",
    group: "metadata",
    scope: "music",
    help: "Write release details (label, catalogue number, barcode, country, media, status, type) into music tags.",
  },
  "media.music.artwork.write": {
    kind: "boolean",
    group: "metadata",
    scope: "music",
    help: "Write a cover image sidecar beside the album's tracks during music enrichment when library.write_metadata is enabled.",
  },
  "media.music.artwork.format": {
    kind: "enum",
    group: "metadata",
    scope: "music",
    values: ["jpeg", "png", "original"],
    help: "Image format for the album cover sidecar. jpeg transcodes; original keeps the provider bytes.",
  },
  "media.music.artwork.size": {
    kind: "enum",
    group: "metadata",
    scope: "music",
    values: ["500", "1200", "original"],
    help: "Longest edge for the album cover sidecar, or original for the provider's full image.",
  },
  "media.music.artwork.filename": {
    kind: "enum",
    group: "metadata",
    scope: "music",
    values: ["cover", "folder"],
    help: "Base filename for the album cover sidecar: cover.jpg or folder.jpg.",
  },
};
