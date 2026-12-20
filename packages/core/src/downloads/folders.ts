/**
 * Our own download-folder layout, independent of any client's category names.
 *
 * A download root is the operator's; the sub-folders under it are ours. Every
 * media type has one English default folder, derived from DOWNLOAD_CATEGORIES
 * so the grab category and the destination folder cannot disagree. Clients
 * that own folder-backed categories (qBittorrent) are asked to create the
 * category with that folder; clients that only take a per-add path are sent
 * the joined path on each grab. Either way the rule lives here once.
 */

import path from "node:path";

import { DOWNLOAD_CATEGORIES, MEDIA_TYPES, type MediaType } from "../domain.js";
import { isUnder } from "../fs/containment.js";
import { resolveClientPath } from "../registry/paths.js";
import type { ClientFolder } from "../clients/types.js";

export interface DownloadFolderSpec {
  readonly mediaType: MediaType;
  readonly label: string;
  /** The category a decided grab is filed under. */
  readonly category: string;
  /** The sub-folder inside the client's download root. */
  readonly folder: string;
}

const FOLDER_LABELS: Readonly<Record<MediaType, string>> = Object.freeze({
  music: "Music",
  tv: "TV",
  movie: "Movies",
});

const SPECS: Readonly<Record<MediaType, DownloadFolderSpec>> = Object.freeze(
  Object.fromEntries(
    MEDIA_TYPES.map((mediaType) => [
      mediaType,
      Object.freeze({
        mediaType,
        label: FOLDER_LABELS[mediaType],
        category: DOWNLOAD_CATEGORIES[mediaType],
        folder: DOWNLOAD_CATEGORIES[mediaType],
      }),
    ]),
  ) as Record<MediaType, DownloadFolderSpec>,
);

/** Every canonical folder, in the fixed media-type order. */
export const DOWNLOAD_FOLDERS: readonly DownloadFolderSpec[] = Object.freeze(
  MEDIA_TYPES.map((mediaType) => SPECS[mediaType]),
);

export function downloadFolderSpec(mediaType: MediaType): DownloadFolderSpec {
  return SPECS[mediaType];
}

/** The canonical folder a category names, matched case-insensitively. */
export function folderForCategory(category: string | null | undefined): DownloadFolderSpec | null {
  const wanted = typeof category === "string" ? category.trim().toLowerCase() : "";
  if (wanted.length === 0) return null;
  for (const spec of DOWNLOAD_FOLDERS) {
    if (spec.category.toLowerCase() === wanted || spec.folder.toLowerCase() === wanted) return spec;
  }
  return null;
}

/**
 * The folder name a category gets. A canonical media category always uses our
 * English folder name, even when a client spells the category `Movies`; any
 * other category keeps its own trimmed name.
 */
export function folderNameForCategory(category: string): string {
  const trimmed = category.trim();
  if (trimmed.length === 0) return trimmed;
  return folderForCategory(trimmed)?.folder ?? trimmed;
}

/** Strips surrounding whitespace and trailing separators, keeping a bare root. */
export function trimDownloadPath(value: string | null | undefined): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (trimmed.length === 0) return "";
  if (/^[\\/]+$/.test(trimmed)) return trimmed.slice(0, 1);
  return trimmed.replace(/[\\/]+$/, "");
}

function separatorOf(base: string): string {
  if (/^[A-Za-z]:$/.test(base)) return "\\";
  return base.includes("\\") && !base.includes("/") ? "\\" : "/";
}

/**
 * `<base>/<folder>`, preserving the base's separator style.
 *
 * A base that already ends with the same folder is kept as-is: an operator who
 * configured a client's path as `/downloads/tv` meant that folder, not
 * `/downloads/tv/tv`. The comparison is case-insensitive because a Windows
 * client reports `D:\Downloads` and `D:\downloads` as one folder.
 */
export function joinDownloadPath(
  basePath: string | null | undefined,
  folder: string,
): string | null {
  const base = trimDownloadPath(basePath);
  const name = folder.trim().replace(/^[\\/]+|[\\/]+$/g, "");
  if (name.length === 0) return base.length > 0 ? base : null;
  if (base.length === 0) return null;
  const rootLike = base === "/" || base === "\\" || /^[A-Za-z]:$/.test(base);
  const separator = separatorOf(base);
  if (rootLike) return base === "/" || base === "\\" ? `${base}${name}` : `${base}${separator}${name}`;
  const last = base.split(/[\\/]+/).pop() ?? "";
  if (last.toLowerCase() === name.toLowerCase()) return base;
  return `${base}${separator}${name}`;
}

/**
 * One spelling for comparing two client-reported paths: slash direction is
 * unified, trailing separators are dropped and Windows-style paths compare
 * case-insensitively.
 */
export function canonicalDownloadPath(value: string | null | undefined): string | null {
  const trimmed = trimDownloadPath(value);
  if (trimmed.length === 0) return null;
  const windows =
    /^[A-Za-z]:/.test(trimmed) || (!trimmed.startsWith("/") && trimmed.includes("\\"));
  let canonical = trimmed.replace(/\\/g, "/");
  if (canonical.length > 1) canonical = canonical.replace(/\/+$/, "");
  return windows ? canonical.toLowerCase() : canonical;
}

export function sameDownloadPath(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  const a = canonicalDownloadPath(left);
  const b = canonicalDownloadPath(right);
  return a !== null && a === b;
}

/**
 * The directory a grab should be sent to.
 *
 * An explicit request path wins. A canonical media category gets its own
 * sub-folder under the client's download root; any other category, and a grab
 * with no category, keeps the configured path exactly as before. A failed
 * default-path read never blocks the add — the client's own default remains a
 * usable outcome.
 */
export async function resolveDownloadDestination(input: {
  readonly requestedSavePath?: string;
  readonly configuredPath?: string | null | undefined;
  readonly category?: string | null | undefined;
  readonly defaultPath?: (() => Promise<string | null>) | undefined;
}): Promise<string | null> {
  if (input.requestedSavePath !== undefined) return input.requestedSavePath;
  const configured = trimDownloadPath(input.configuredPath);
  const category = input.category?.trim() ?? "";
  if (category.length === 0 || folderForCategory(category) === null) {
    return configured.length > 0 ? configured : null;
  }
  let base = configured;
  if (base.length === 0 && input.defaultPath !== undefined) {
    try {
      base = trimDownloadPath(await input.defaultPath());
    } catch {
      base = "";
    }
  }
  if (base.length === 0) return null;
  return joinDownloadPath(base, folderNameForCategory(category));
}

export type DownloadFolderMode = "categories" | "paths" | "manual";

export type DownloadFolderState =
  | "present"
  | "missing"
  | "no-folder"
  | "different-folder"
  | "routed"
  | "no-base"
  | "manual";

export interface DownloadFolderAssignment {
  readonly mediaType: MediaType;
  readonly label: string;
  readonly category: string;
  /** The client-side path this folder should own; null when no base is known. */
  readonly path: string | null;
  /** The client's own category spelling, when one matched case-insensitively. */
  readonly existingName: string | null;
  readonly existingPath: string | null;
  readonly state: DownloadFolderState;
  /** True when an explicit repair can set the path of a pathless category. */
  readonly repairable: boolean;
}

function findExisting(
  folders: readonly ClientFolder[],
  category: string,
): ClientFolder | undefined {
  const wanted = category.toLowerCase();
  return (
    folders.find((folder) => folder.name === category) ??
    folders.find((folder) => folder.name.toLowerCase() === wanted)
  );
}

function nonEmptyPath(value: string | null | undefined): string | null {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Compare the canonical layout with what a client currently holds.
 *
 * Existing custom paths are reported, never overwritten. A category with no
 * path is repairable by an explicit action; a missing one is created by the
 * apply step. `manual` clients (SABnzbd) cannot be provisioned through an API.
 */
export function assignDownloadFolders(input: {
  readonly basePath: string | null;
  readonly existing: readonly ClientFolder[];
  readonly mode: DownloadFolderMode;
  readonly mediaTypes?: readonly MediaType[] | undefined;
}): DownloadFolderAssignment[] {
  const mediaTypes = input.mediaTypes ?? MEDIA_TYPES;
  return mediaTypes.map((mediaType) => {
    const spec = SPECS[mediaType];
    if (input.mode === "manual") {
      return {
        mediaType,
        label: spec.label,
        category: spec.category,
        path: null,
        existingName: null,
        existingPath: null,
        state: "manual" as const,
        repairable: false,
      };
    }

    const expected = joinDownloadPath(input.basePath, spec.folder);
    if (input.mode === "paths") {
      return {
        mediaType,
        label: spec.label,
        category: spec.category,
        path: expected,
        existingName: null,
        existingPath: null,
        state: expected === null ? "no-base" : "routed",
        repairable: false,
      };
    }

    const existing = findExisting(input.existing, spec.category);
    const existingPath = nonEmptyPath(existing?.path);
    let state: DownloadFolderState;
    if (expected === null) state = "no-base";
    else if (existing === undefined) state = "missing";
    else if (existingPath === null) state = "no-folder";
    else if (sameDownloadPath(existingPath, expected)) state = "present";
    else state = "different-folder";

    return {
      mediaType,
      label: spec.label,
      category: spec.category,
      path: expected,
      existingName: existing?.name ?? null,
      existingPath,
      state,
      repairable: state === "no-folder" && expected !== null,
    };
  });
}

/**
 * Resolve a client-side folder to a directory this process can create.
 *
 * Only a path inside `import.download_root` qualifies: a mapping whose local
 * side lies outside the configured root is a different namespace, and creating
 * a folder there would be a write the importer never promised. With no
 * mappings configured, the client path itself is used only when it already
 * lives inside the root.
 */
export function localDownloadFolderPath(input: {
  readonly clientPath: string | null;
  readonly pathMappings: readonly string[];
  readonly downloadRoot: string;
}): string | null {
  const root = trimDownloadPath(input.downloadRoot);
  if (root.length === 0 || input.clientPath === null) return null;

  let candidate: string | null = null;
  if (input.pathMappings.length > 0) {
    const resolved = resolveClientPath(input.pathMappings, input.clientPath);
    if (resolved.ok) candidate = resolved.path;
  } else if (path.isAbsolute(input.clientPath)) {
    candidate = input.clientPath;
  }
  if (candidate === null) return null;
  return isUnder(root, candidate) ? candidate : null;
}
