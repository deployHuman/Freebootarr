/**
 * The media-type scope: `media.<type>.` is a prefix in the one settings store,
 * never a second store. `settings.ts` declares the leaves; this module is the
 * reader that decides which one a caller gets.
 *
 * **This settles the media-type half of the collections question only.** A
 * media type is a fixed vocabulary (`MEDIA_TYPES`), so it can be a namespace in
 * a key/value table without a new shape. A second *instance* or *indexer*
 * collection is a user-created set with no fixed membership: it needs its own
 * shape, its own identity and its own migration, and nothing here implies one.
 * Do not point a collection at this prefix because the name looks close.
 *
 * The resolution rule is the compatibility window. A scoped read asks for
 * `media.<type>.<key>` first; declared leaves include the switches, roots,
 * quality, naming, indexer categories and search tiers. A scoped leaf not
 * declared for a type falls back to the shared `<key>` it has always used. A
 * key declared in neither place is a programming error and throws immediately,
 * so a typo cannot quietly read `undefined` and look like "off" or "unset".
 */

import { GATE, MEDIA_TYPES, isMediaType, type MediaType } from "../domain.js";
import { MEDIA_LEAF } from "./leaves.js";
import type { PolicyReason, Rating } from "../engine/types.js";
import { MUSIC_QUALITY_LADDER } from "../engine/media/music.js";
import { MOVIE_QUALITY_LADDER } from "../engine/media/movie.js";
import { TV_QUALITY_LADDER } from "../engine/media/tv.js";
import { effectiveSettings, getPath, leafKeys } from "../settings.js";
import type { MediaMetadataLayout, ScreenCastImages, Settings } from "../settings.js";
import {
  asSiteTiers,
  MEDIA_INDEXER_CATEGORIES_LEAF,
  MEDIA_INDEXER_TIERS_LEAF,
  type SiteTiers,
} from "../settings/media-indexers.js";

/** The scope marker; a scoped leaf is `<prefix>.<type>.<key>`. */
export { MEDIA_LEAF } from "./leaves.js";

export const MEDIA_SCOPE_PREFIX = "media";

// Declarations are static (`SETTING_SPECS` and `DEFAULTS` are frozen at load),
// so one snapshot of the leaf set is the whole declaration check.
const DECLARED_LEAVES: ReadonlySet<string> = new Set(leafKeys());

function requireMediaType(value: unknown): MediaType {
  if (!isMediaType(value)) {
    throw new TypeError(`media type must be one of ${MEDIA_TYPES.join(", ")} (got ${String(value)})`);
  }
  return value;
}

/**
 * Read one leaf in a media type's scope, falling back to the shared leaf.
 *
 * The scoped key wins only when it is a declared leaf, so a row stored in the
 * namespace cannot shadow the shared value before the code that reads it is
 * renamed. Passing an already-namespaced key is refused: it
 * would resolve to another type's value under a correct-looking name.
 */
export function scopedSetting<T>(
  key: string,
  type: MediaType,
  settings: Settings = effectiveSettings(),
): T {
  if (typeof key !== "string" || key.length === 0) {
    throw new TypeError("a scoped setting key must be a non-empty dotted leaf");
  }
  if (key === MEDIA_SCOPE_PREFIX || key.startsWith(`${MEDIA_SCOPE_PREFIX}.`)) {
    throw new TypeError(
      `"${key}" is already namespaced; pass the leaf below ${MEDIA_SCOPE_PREFIX}.<type> instead`,
    );
  }
  const mediaType = requireMediaType(type);
  const scopedKey = `${MEDIA_SCOPE_PREFIX}.${mediaType}.${key}`;
  if (DECLARED_LEAVES.has(scopedKey)) {
    const scoped = getPath(settings, scopedKey);
    if (scoped !== undefined) return scoped as T;
  }
  if (!DECLARED_LEAVES.has(key)) {
    throw new TypeError(
      `"${key}" is neither a shared setting nor declared for ${mediaType} as "${scopedKey}"; ` +
        "declare it in SETTING_SPECS and DEFAULTS before reading it",
    );
  }
  return getPath(settings, key) as T;
}

/** Whether a media type runs at all. Absent row means on, the code default. */
export function mediaEnabled(type: MediaType, settings: Settings = effectiveSettings()): boolean {
  return scopedSetting<boolean>(MEDIA_LEAF.enabled, type, settings);
}

/**
 * Whether this type's auto-download switch is on, independent of `enabled`.
 *
 * The media report surfaces this so a page can say wanted items are saved but
 * not being pursued even while the type remains visible.
 */
export function mediaAcquireEnabled(type: MediaType, settings: Settings = effectiveSettings()): boolean {
  return scopedSetting<boolean>(MEDIA_LEAF.acquire, type, settings) !== false;
}

/**
 * Whether the scheduled music discovery job may add new releases to Wanted.
 *
 * Music-only: no other media type has a scheduled discovery pipeline. Manual
 * discovery runs are not gated by this — they are the operator asking now.
 */
export function musicDiscoveryEnabled(settings: Settings = effectiveSettings()): boolean {
  return scopedSetting<boolean>(MEDIA_LEAF.discover, "music", settings) !== false;
}

/**
 * Whether this type may be downloaded, or only imported from what is on disk.
 *
 * A library-only install — films and shows curated by another tool, music
 * fetched here — says so once per type. Off refuses grabs and makes automatic
 * acquisition skip the type; it never stops a manual wanted add, a discovery
 * run, a scan, an import or the catalog.
 */
export function acquisitionEnabled(type: MediaType, settings: Settings = effectiveSettings()): boolean {
  return mediaEnabled(type, settings) && mediaAcquireEnabled(type, settings);
}

/**
 * Where files of this media type are placed.
 *
 * A person with music, films and TV in three trees cannot express that with one
 * leaf, so `media.<type>.library_root` wins when it is set and blank falls back
 * to the shared `import.library_root`. The fallback is the compatibility window,
 * in the same shape `scopedSetting` already uses for `enabled`.
 *
 * A blank answer for *both* is returned as blank rather than thrown: the setup
 * check is what reports "no root yet", and a getter that threw would turn a
 * half-finished install into a 500 on every placement.
 */
export function libraryRootFor(type: MediaType, settings: Settings = effectiveSettings()): string {
  const scoped = scopedSetting<string>(MEDIA_LEAF.libraryRootLeaf, type, settings);
  if (typeof scoped === "string" && scoped.trim().length > 0) return scoped.trim();
  return settings.import.library_root.trim();
}

/**
 * Every media type's root, for a report or a CLI listing.
 */
export function libraryRoots(
  settings: Settings = effectiveSettings(),
): Readonly<Record<MediaType, string>> {
  return Object.fromEntries(
    MEDIA_TYPES.map((type) => [type, libraryRootFor(type, settings)]),
  ) as Record<MediaType, string>;
}

/**
 * Whether a better edition may replace a better encode for this media type.
 *
 * Read by the upgrade comparator, which is the only consumer: the *ranking* of
 * candidates still treats an edition as a scorer, so two good candidates are
 * ordered the same way whether this is on or off. What it changes is the answer
 * to "is this worth replacing what I have".
 */
export function editionOutranksBitrate(type: MediaType): boolean {
  return scopedSetting<boolean>(MEDIA_LEAF.editionOutranksBitrate, type);
}

/** The enabled types in `MEDIA_TYPES` order, so no caller has to sort them. */
export function enabledMediaTypes(settings = effectiveSettings()): readonly MediaType[] {
  return MEDIA_TYPES.filter((type) => scopedSetting<boolean>(MEDIA_LEAF.enabled, type, settings));
}

const QUALITY_LADDERS: Readonly<Record<MediaType, readonly { readonly id: string }[]>> = {
  music: MUSIC_QUALITY_LADDER,
  movie: MOVIE_QUALITY_LADDER,
  tv: TV_QUALITY_LADDER,
};

function ladderRank(type: MediaType, step: string): number | null {
  if (step === "any" || step === "none" || step.length === 0) return null;
  const rank = QUALITY_LADDERS[type].findIndex((entry) => entry.id === step);
  return rank === -1 ? null : rank;
}

/** Lowest quality rank admitted by this type's profile; null means any. */
export function mediaQualityProfileFloor(
  type: MediaType,
  settings: Settings = effectiveSettings(),
): number | null {
  const profile = scopedSetting<string>(MEDIA_LEAF.quality.profile, type, settings);
  return ladderRank(type, profile);
}

/** Highest quality rank admitted by this type's ceiling; null means any. */
export function mediaQualityCeilingRank(
  type: MediaType,
  settings: Settings = effectiveSettings(),
): number | null {
  const ceiling = scopedSetting<string>(MEDIA_LEAF.quality.ceiling, type, settings);
  return ladderRank(type, ceiling);
}

/** Quality rank at which upgrades stop; null means no cutoff. */
export function mediaQualityCutoffRank(
  type: MediaType,
  settings: Settings = effectiveSettings(),
): number | null {
  const cutoff = scopedSetting<string>(MEDIA_LEAF.quality.cutoff, type, settings);
  return ladderRank(type, cutoff);
}

/** Whether this media type may replace an imported file with a better release. */
export function mediaQualityUpgradesAllowed(
  type: MediaType,
  settings: Settings = effectiveSettings(),
): boolean {
  return scopedSetting<boolean>(MEDIA_LEAF.quality.upgradeAllowed, type, settings) !== false;
}

/** The quality-gate leaves a page shows and links to its settings. */
export interface MediaQualityGate {
  readonly profile: string;
  readonly ceiling: string;
  readonly cutoff: string;
  readonly upgradeAllowed: boolean;
}

/** The effective quality gate for one media type, without revealing raw settings. */
export function mediaQualityGate(
  type: MediaType,
  settings: Settings = effectiveSettings(),
): MediaQualityGate {
  return {
    profile: scopedSetting<string>(MEDIA_LEAF.quality.profile, type, settings),
    ceiling: scopedSetting<string>(MEDIA_LEAF.quality.ceiling, type, settings),
    cutoff: scopedSetting<string>(MEDIA_LEAF.quality.cutoff, type, settings),
    upgradeAllowed: scopedSetting<boolean>(MEDIA_LEAF.quality.upgradeAllowed, type, settings) !== false,
  };
}

/** Sources attached to quality-gate reasons; stable so callers and tests can name them. */
export const QUALITY_GATE_SOURCE = Object.freeze({
  profile: "media.quality-profile",
  ceiling: "media.quality-ceiling",
} as const);

/**
 * Floor and ceiling rejections for one already-rated candidate. One home for
 * the rule and its wording, shared by wanted acquisition and the evaluate
 * route so the two cannot drift apart.
 */
export function mediaQualityGateReasons(
  rating: Rating,
  type: MediaType,
  settings: Settings = effectiveSettings(),
): PolicyReason[] {
  if (rating.rank < 0) return [];
  const floor = mediaQualityProfileFloor(type, settings);
  if (floor !== null && rating.rank < floor) {
    return [
      {
        code: GATE.qualityNotAllowed,
        severity: "reject",
        message: `quality rank ${rating.rank} (${rating.label}) is below the ${type} quality profile floor rank ${floor}`,
        source: QUALITY_GATE_SOURCE.profile,
      },
    ];
  }
  const ceiling = mediaQualityCeilingRank(type, settings);
  if (ceiling !== null && rating.rank > ceiling) {
    return [
      {
        code: GATE.qualityNotAllowed,
        severity: "reject",
        message: `quality rank ${rating.rank} (${rating.label}) is above the ${type} quality ceiling rank ${ceiling}`,
        source: QUALITY_GATE_SOURCE.ceiling,
      },
    ];
  }
  return [];
}

/** Canonical indexer category ids configured for this media type; empty means all. */
export function mediaIndexerCategories(
  type: MediaType,
  settings: Settings = effectiveSettings(),
): readonly number[] {
  const categories = scopedSetting<readonly number[]>(
    MEDIA_INDEXER_CATEGORIES_LEAF,
    type,
    settings,
  );
  const rawCategories: unknown = categories;
  return Array.isArray(rawCategories) ? categories : [];
}

/**
 * Ordered site tiers configured for this media type; empty means every enabled
 * site (one implicit parallel tier). The tier planner expands these ids against
 * the built adapters and reports ids that match none.
 */
export function mediaIndexerTiers(
  type: MediaType,
  settings: Settings = effectiveSettings(),
): SiteTiers {
  return asSiteTiers(scopedSetting<unknown>(MEDIA_INDEXER_TIERS_LEAF, type, settings));
}

/** Folder and file name templates for this media type. */
export function mediaNaming(
  type: MediaType,
  settings: Settings = effectiveSettings(),
): { readonly template: string; readonly folder_template: string } {
  return {
    template: scopedSetting<string>(MEDIA_LEAF.naming.template, type, settings),
    folder_template: scopedSetting<string>(MEDIA_LEAF.naming.folderTemplate, type, settings),
  };
}

/** Admission caps for one media type's wanted list, read through the scope. */
export function mediaWantedLimits(
  type: MediaType,
  settings: Settings = effectiveSettings(),
): { readonly maxPerDay: number; readonly maxTotal: number } {
  return {
    maxPerDay: scopedSetting<number>(MEDIA_LEAF.wanted.maxPerDay, type, settings),
    maxTotal: scopedSetting<number>(MEDIA_LEAF.wanted.maxTotal, type, settings),
  };
}

/** Most new wanted items one discovery run may add for this media type; 0 disables the cap. */
export function mediaWantedMaxPerRun(
  type: MediaType,
  settings: Settings = effectiveSettings(),
): number {
  return scopedSetting<number>(MEDIA_LEAF.wanted.maxPerRun, type, settings);
}

export type MediaMetadataMode = "overwrite" | "fill-missing";

export function mediaMetadataMode(
  type: MediaType,
  settings: Settings = effectiveSettings(),
): MediaMetadataMode {
  return scopedSetting<MediaMetadataMode>(MEDIA_LEAF.metadata.mode, type, settings);
}

export function mediaMetadataLayout(
  type: MediaType,
  settings: Settings = effectiveSettings(),
): MediaMetadataLayout {
  return scopedSetting<MediaMetadataLayout>(MEDIA_LEAF.metadata.layout, type, settings);
}

export function mediaMetadataNfo(type: MediaType, settings: Settings = effectiveSettings()): boolean {
  return scopedSetting<boolean>(MEDIA_LEAF.metadata.nfo, type, settings);
}

export function mediaMetadataJson(type: MediaType, settings: Settings = effectiveSettings()): boolean {
  return scopedSetting<boolean>(MEDIA_LEAF.metadata.json, type, settings);
}

/** Where actor headshots in a screen NFO come from. Music has no cast. */
export function mediaCastImages(
  type: MediaType,
  settings: Settings = effectiveSettings(),
): ScreenCastImages {
  if (type === "music") return "off";
  const value = scopedSetting<string>(MEDIA_LEAF.metadata.castImages, type, settings);
  return value === "remote" || value === "off" ? value : "local";
}

/** The media server's path for a screen library; blank means this app's path. */
export function mediaCastImagesPath(
  type: MediaType,
  settings: Settings = effectiveSettings(),
): string {
  if (type === "music") return "";
  return scopedSetting<string>(MEDIA_LEAF.metadata.castImagesPath, type, settings).trim();
}

export interface MediaMusicArtwork {
  readonly write: boolean;
  readonly format: "jpeg" | "png" | "original";
  readonly size: "500" | "1200" | "original";
  readonly filename: "cover" | "folder";
}

/** Whether this type writes provider artwork during a metadata write. */
export function mediaArtworkWrite(type: MediaType, settings: Settings = effectiveSettings()): boolean {
  return scopedSetting<boolean>(MEDIA_LEAF.artwork.write, type, settings);
}

export function musicArtworkSettings(settings: Settings = effectiveSettings()): MediaMusicArtwork {
  return {
    write: scopedSetting<boolean>(MEDIA_LEAF.artwork.write, "music", settings),
    format: scopedSetting<MediaMusicArtwork["format"]>(MEDIA_LEAF.artwork.format, "music", settings),
    size: scopedSetting<MediaMusicArtwork["size"]>(MEDIA_LEAF.artwork.size, "music", settings),
    filename: scopedSetting<MediaMusicArtwork["filename"]>(MEDIA_LEAF.artwork.filename, "music", settings),
  };
}

export function musicTagFieldSettings(
  settings: Settings = effectiveSettings(),
): { readonly basic: boolean; readonly ids: boolean; readonly release_details: boolean } {
  return {
    basic: scopedSetting<boolean>(MEDIA_LEAF.metadata.tagFields.basic, "music", settings),
    ids: scopedSetting<boolean>(MEDIA_LEAF.metadata.tagFields.ids, "music", settings),
    release_details: scopedSetting<boolean>(MEDIA_LEAF.metadata.tagFields.releaseDetails, "music", settings),
  };
}
