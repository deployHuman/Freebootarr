/** Media-namespace settings shapes: shared metadata, artwork and per-type leaves. */

/** Target naming profile for a player reading the library. */
export type MediaMetadataLayout = "kodi-jellyfin" | "plex";

/** How a media type's own metadata sidecars and embedded tags are written. */
export interface MediaMetadataSettings {
  /** Overwrite existing canonical fields, or only fill blanks. */
  mode: "overwrite" | "fill-missing";
  /** Write the type's NFO sidecar (music: album.nfo, movie: movie.nfo, TV: tvshow.nfo). */
  nfo: boolean;
  /** Write a machine-readable JSON sidecar beside the NFO. */
  json: boolean;
}

export interface ScreenMetadataSettings extends MediaMetadataSettings {
  /** Target naming/layout profile for the media player reading the library. */
  layout: MediaMetadataLayout;
  /** Where actor headshots in a written NFO come from. */
  cast_images: ScreenCastImages;
  /**
   * The library path as the media server sees it, when that differs from this
   * app's path; local headshot paths in the NFO start with it. Blank keeps
   * this app's own path.
   */
  cast_images_path: string;
}

/** Local files in the library root's `.actors` folder, remote TMDb URLs, or none. */
export type ScreenCastImages = "local" | "remote" | "off";

export interface MusicMetadataTagFields {
  /** Basic tags: title, artist, album, track/disc numbers, date, genre, composer. */
  basic: boolean;
  /** MusicBrainz ids: release, release group, artist, release track and recording. */
  ids: boolean;
  /** Release details: label, catalogue number, barcode, country, media, status, type. */
  release_details: boolean;
}

export interface MusicMetadataSettings extends MediaMetadataSettings {
  tag_fields: MusicMetadataTagFields;
}

export interface MediaArtworkSettings {
  /** Write provider artwork beside the media files when metadata writes run. */
  write: boolean;
}

export interface MusicArtworkSettings extends MediaArtworkSettings {
  format: "jpeg" | "png" | "original";
  /** Longest edge in pixels, or "original" to keep the provider's bytes. */
  size: "500" | "1200" | "original";
  filename: "cover" | "folder";
}

export interface MediaSettings {
  enabled: boolean;
  /**
   * May this type be downloaded automatically — searched, grabbed and
   * backfilled — or only imported from files already on disk? A person who
   * curates their films elsewhere wants the library view without a second
   * acquisition engine racing it; off leaves every manual add, scan, adopt,
   * import and catalog path alone.
   */
  acquire: boolean;
  /**
   * Admission caps for this media type's wanted list. `max_per_run` caps how
   * many new items one discovery run may add; `max_per_day` counts new items
   * in a rolling 24-hour window; `max_total` counts active items (wanted,
   * found, grabbed). Zero disables the corresponding cap.
   */
  wanted: {
    max_per_day: number;
    max_total: number;
    max_per_run: number;
  };
  /**
   * May a better edition replace a better encode? Off means bitrate and
   * format win, which is what every existing ranking already assumes.
   */
  edition_outranks_bitrate: boolean;
  /**
   * Where files of this type are placed. Blank means "use
   * `import.library_root`", which is what every single-collection install
   * wants — and a person with music, films and TV in three trees needs one
   * root each, because one leaf for all three cannot be right.
   */
  library_root: string;
  /** Quality floor, ceiling, cutoff and replacement policy for this media type. */
  quality: {
    profile: string;
    ceiling: string;
    cutoff: string;
    upgrade_allowed: boolean;
  };
  /** Folder and file templates used when the library organises a file. */
  naming: {
    template: string;
    folder_template: string;
  };
  /**
   * Canonical categories sent and the ordered site tiers searched for
   * this media type; an empty list means "all" for both.
   */
  indexers: {
    categories: number[];
    tiers: string[][];
  };
  metadata: ScreenMetadataSettings;
  artwork: MediaArtworkSettings;
}
