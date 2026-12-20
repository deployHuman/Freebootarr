/**
 * Turning one app's root folders into paths this server can write.
 *
 * The old app reports its own namespace. An exact match is the only certain
 * answer; a basename match is a suggestion a person confirms. Nothing here
 * writes a setting or touches the disk — it is a pure function over the
 * candidates `GET /api/setup/roots` already publishes.
 */

import { basename, posix } from "node:path";
import type { MediaType } from "../domain.js";
import { MEDIA_LEAF } from "../media/leaves.js";
import { mediaSettingKey } from "../settings/media-indexers.js";
import type { ArrFsCandidate, ArrRootPlanItem, ArrSettingAction } from "./types.js";

/** The shared leaf a per-type root scopes; `scopedSetting` takes this, not the full key. */
export const MEDIA_ROOT_LEAF = MEDIA_LEAF.libraryRootLeaf;

/** The shared leaf each media type's switch scopes. */
export const MEDIA_ENABLED_LEAF = MEDIA_LEAF.enabled;

/** The full key a per-type root is stored under. */
export function mediaRootKey(mediaType: MediaType): string {
  return mediaSettingKey(mediaType, MEDIA_ROOT_LEAF);
}

/** The full key each media type's switch is stored under. */
export function mediaEnabledKey(mediaType: MediaType): string {
  return mediaSettingKey(mediaType, MEDIA_ENABLED_LEAF);
}

/** A path as the planner compares it: posix, absolute, no trailing slash. */
export function normalisePath(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) return "";
  // A Windows path is not a path this process can write; returning it as-is
  // lets the caller report "no candidate" instead of inventing a posix one.
  if (/^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.includes("\\")) return trimmed;
  const normalised = posix.normalize(trimmed);
  return normalised.length > 1 ? normalised.replace(/\/+$/, "") : normalised;
}

function candidateExists(path: string, candidates: readonly ArrFsCandidate[]): boolean {
  const wanted = normalisePath(path);
  if (wanted.length === 0) return false;
  return candidates.some(
    (candidate) => candidate.writable && normalisePath(candidate.path) === wanted,
  );
}

/**
 * The one basename match, or null when none or several candidates fit.
 * Several fits mean the operator must choose; picking the first would be a
 * guess presented as a mapping.
 */
function basenameMatch(
  target: string,
  candidates: readonly ArrFsCandidate[],
): string | null {
  const wanted = basename(target);
  if (wanted.length === 0 || wanted === "/" || wanted === ".") return null;
  const matches = new Set(
    candidates
      .filter((candidate) => candidate.writable)
      .map((candidate) => normalisePath(candidate.path))
      .filter((path) => path.length > 0 && basename(path) === wanted),
  );
  return matches.size === 1 ? ([...matches][0] ?? null) : null;
}

export interface ArrRootSuggestion {
  readonly to: string;
  readonly exists: boolean;
  readonly match: "exact" | "basename" | "none";
}

/** What one source path should become here, with no decision about writing it. */
export function suggestRoot(
  targetPath: string,
  candidates: readonly ArrFsCandidate[],
): ArrRootSuggestion {
  const target = normalisePath(targetPath);
  if (target.length === 0) return { to: "", exists: false, match: "none" };

  if (candidateExists(target, candidates)) {
    return { to: target, exists: true, match: "exact" };
  }

  const matched = basenameMatch(target, candidates);
  if (matched !== null) return { to: matched, exists: true, match: "basename" };
  return { to: "", exists: false, match: "none" };
}

/** What writing `to` over `current` would mean. */
export function rootAction(current: string, to: string): ArrSettingAction {
  if (to.length === 0) return current.length > 0 ? "keep" : "skip";
  if (current.length === 0) return "set";
  return normalisePath(current) === normalisePath(to) ? "keep" : "conflict";
}

/**
 * One planned root, with the person's confirmed choice taking precedence.
 * A choice is used even when it is not in the candidate list: the person may
 * know a path the listing did not show, and the folders step will preflight it.
 */
export function planRoot(
  key: string,
  mediaType: MediaType,
  from: string,
  current: string,
  candidates: readonly ArrFsCandidate[],
  choice: string | undefined,
): ArrRootPlanItem {
  const picked = choice?.trim() ?? "";
  const suggestion = suggestRoot(from, candidates);
  const to = picked.length > 0 ? normalisePath(picked) : suggestion.to;
  const exists =
    picked.length > 0 ? candidateExists(picked, candidates) : suggestion.exists;
  return {
    key,
    mediaType,
    from,
    to,
    exists,
    match: picked.length > 0 ? (exists ? "exact" : "none") : suggestion.match,
    current,
    action: rootAction(current, to),
  };
}

/** A root candidate the server read, before the planner flattens it. */
export interface ArrFsRoot {
  readonly path: string;
  readonly writable: boolean;
  readonly children?: readonly string[];
}

/**
 * Candidates and their one level of children. A child inherits the parent's
 * writability: the listing checks the parent, and a false positive is caught
 * by the folders step's own write probe, not by this suggestion.
 */
export function flattenFsRoots(roots: readonly ArrFsRoot[]): ArrFsCandidate[] {
  const byPath = new Map<string, ArrFsCandidate>();
  for (const root of roots) {
    const path = normalisePath(root.path);
    if (path.length > 0) byPath.set(path, { path, writable: root.writable });
    for (const child of root.children ?? []) {
      const childPath = normalisePath(child);
      if (childPath.length > 0) {
        byPath.set(childPath, { path: childPath, writable: root.writable });
      }
    }
  }
  return [...byPath.values()];
}
