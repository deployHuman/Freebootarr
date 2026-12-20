/**
 * Dotted leaf names below `media.<type>.`, the one home for the keys the media
 * reader and its callers spell.
 *
 * `scopedSetting` takes a leaf, never a full namespaced key; callers that need
 * the full key build it with `mediaSettingKey` from `settings/media-indexers.ts`.
 */

export const MEDIA_LEAF = {
  enabled: "enabled",
  discover: "discover",
  acquire: "acquire",
  libraryRootLeaf: "library_root",
  editionOutranksBitrate: "edition_outranks_bitrate",
  quality: {
    profile: "quality.profile",
    ceiling: "quality.ceiling",
    cutoff: "quality.cutoff",
    upgradeAllowed: "quality.upgrade_allowed",
  },
  naming: {
    template: "naming.template",
    folderTemplate: "naming.folder_template",
  },
  wanted: {
    maxPerDay: "wanted.max_per_day",
    maxTotal: "wanted.max_total",
    maxPerRun: "wanted.max_per_run",
  },
  metadata: {
    mode: "metadata.mode",
    layout: "metadata.layout",
    nfo: "metadata.nfo",
    json: "metadata.json",
    castImages: "metadata.cast_images",
    castImagesPath: "metadata.cast_images_path",
    tagFields: {
      basic: "metadata.tag_fields.basic",
      ids: "metadata.tag_fields.ids",
      releaseDetails: "metadata.tag_fields.release_details",
    },
  },
  artwork: {
    write: "artwork.write",
    format: "artwork.format",
    size: "artwork.size",
    filename: "artwork.filename",
  },
} as const;
