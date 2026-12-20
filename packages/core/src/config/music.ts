import { bool, scopedTo } from "./spec.js";

/**
 * Writing embedded metadata. Off, and a fence in `scripts/check-drift.sh`
 * fails on a tag writer that appears without this setting and a preview.
 */
export const music = Object.freeze({
  writeTags: scopedTo(
    "music",
    bool(
      "music.write_tags",
      false,
      "Rewrite embedded metadata during tag repair. Off by default; every write needs a preview, a backup and an explicit yes.",
    ),
  ),
});
