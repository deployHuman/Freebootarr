/**
 * Small route helpers for the v3 compatibility surface: pagination, id parsing,
 * and the one folded controller-name table.
 */

import { CONFIG, type Policies } from "@freebootarr/core";
import { HttpError, integerParam } from "./http.js";

export function raterOf(policy: Policies["tv"] | Policies["movie"] | Policies["music"]) {
  const active = policy.activeRater();
  return active === null ? null : { id: active.id, version: active.version };
}

export function positivePageParam(url: URL, name: string, fallback: number, max?: number): number {
  const value = integerParam(url, name);
  if (value === undefined) return fallback;
  if (value < 1) throw new HttpError(400, `${name} must be a positive integer`);
  return max === undefined ? value : Math.min(value, max);
}

export function idParam(raw: string | undefined): number {
  if (raw === undefined || !/^\d+$/.test(raw)) {
    throw new HttpError(400, "id must be a positive integer");
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new HttpError(400, "id must be a positive integer");
  }
  return value;
}

/**
 * The page window a v3 client asks for: v3's own default page size (10, so a
 * client that omits `pageSize` pages as it expects) and the one list ceiling
 * every route clamps to (`list.maxLimit`).
 */
export function pageWindow(url: URL): { page: number; pageSize: number; offset: number } {
  const page = positivePageParam(url, "page", 1);
  const pageSize = positivePageParam(url, "pageSize", 10, CONFIG.list.maxLimit.default);
  return { page, pageSize, offset: (page - 1) * pageSize };
}

export function pageOf<TRecord>(
  records: readonly TRecord[],
  url: URL,
): { page: number; pageSize: number; totalRecords: number; slice: readonly TRecord[] } {
  const { page, pageSize, offset } = pageWindow(url);
  return {
    page,
    pageSize,
    totalRecords: records.length,
    slice: records.slice(offset, offset + pageSize),
  };
}

/**
 * The controller names this router answers, folded once.
 *
 * A v3 client spells them the way a C# type is spelled — `/qualityProfile`,
 * `/rootfolder`, `/system/status` — and the path is case-sensitive, so a
 * lowercase literal comparison made the first data call of Seerr's Add-Server
 * handshake a 404. Every route below is selected through this list with a
 * lowercase literal, so a new controller cannot be added with a different
 * casing beside an old one; there is one spelling in the comparisons and every
 * request spelling folds into it.
 */
export const COMPAT_CONTROLLERS = Object.freeze([
  "system",
  "health",
  "qualityprofile",
  "rootfolder",
  "tag",
  "languageprofile",
  "series",
  "movie",
  "episode",
  "command",
  "queue",
  "history",
  "release",
] as const);

export type CompatController = (typeof COMPAT_CONTROLLERS)[number];

export function compatController(segment: string | undefined): CompatController | null {
  // An empty path below `/api/v3` has no controller; `null` is the same answer a
  // segment this surface does not know gets.
  if (segment === undefined) return null;
  const folded = segment.toLowerCase();
  return (COMPAT_CONTROLLERS as readonly string[]).includes(folded)
    ? (folded as CompatController)
    : null;
}

/** Bazarr's probe asks the unversioned path before the version switch. */
export const COMPAT_UNVERSIONED_STATUS = "/api/system/status";
