/**
 * Which mounted share looks like which library, ranked and explained.
 *
 * P0 is the join between two facts this process already has: the mounts it can
 * see and the roots a person configured. No network, no scan, no write — a wrong
 * guess costs one sentence in the wizard, so the ranker prefers the evidence it
 * can see (a writable mount named after the share) and says out loud why.
 *
 * One suggestion per purpose, because the folders step asks one question per
 * purpose; showing two rows of "Movies" would be a puzzle, not a choice.
 */
import path from "node:path";

import { purposeOfName } from "./hints.js";
import {
  type MountRoot,
  type ShareSource,
  type StoragePurpose,
  type StorageRootSuggestion,
  type StorageSuggestionOptions,
} from "./types.js";

/** The folders step asks in this order, so the suggestion order does not depend on the mount table. */
const PURPOSE_ORDER: readonly StoragePurpose[] = ["music", "movie", "tv", "download"];

const PURPOSE_LABEL: Readonly<Record<StoragePurpose, string>> = {
  music: "Music",
  movie: "Movies",
  tv: "TV",
  download: "Downloads",
};

interface ScoredCandidate {
  readonly purpose: StoragePurpose;
  readonly root: MountRoot;
  readonly share: ShareSource;
  readonly matchedBy: "share-name" | "path-name";
  readonly score: number;
}

/**
 * The canonical spelling of a share, for a fixture that did not carry the
 * kernel's source. A candidate read from `/proc/mounts` always has one.
 */
function sourceOf(share: ShareSource): string {
  return share.protocol === "smb"
    ? `//${share.host}/${share.name}`
    : `${share.host}:${share.name}`;
}

function isSameOrUnder(parent: string, child: string): boolean {
  return child === parent || child.startsWith(`${parent}${path.sep}`);
}

/** The deepest of the roots' own mount targets at or above the suggestion. */
function mountTargetOf(target: string, roots: readonly MountRoot[]): string {
  let found: string | undefined;
  for (const root of roots) {
    if (!root.mount || !isSameOrUnder(root.path, target)) continue;
    // Every candidate here is an ancestor of one path, so the longer string is
    // the deeper mount.
    if (found === undefined || root.path.length > found.length) found = root.path;
  }
  return found ?? target;
}

function beats(candidate: ScoredCandidate, current: ScoredCandidate): boolean {
  if (candidate.score !== current.score) return candidate.score > current.score;
  if (candidate.root.path.length !== current.root.path.length) {
    return candidate.root.path.length < current.root.path.length;
  }
  return candidate.root.path < current.root.path;
}

function reasonFor(candidate: ScoredCandidate, mountTarget: string): string {
  const { share, root, purpose } = candidate;
  const sentence =
    `${share.name} on ${share.host} is mounted at ${mountTarget} ` +
    `and looks like your ${PURPOSE_LABEL[purpose]} folder.`;
  // A read-only share is a working library root: scanning and adopting only
  // read it. Only the deliberate writes refuse, and they refuse on their own.
  return root.writable
    ? sentence
    : `${sentence} It is mounted read-only, so scanning and adopting work and ` +
      "organise and tag repair will refuse until it can write.";
}

export function storagePurposeHint(
  share: ShareSource, appPath: string,
): Pick<StorageRootSuggestion, "purpose" | "matchedBy"> | null {
  // An NFS share is named by its full export path; only the last segment
  // is a folder name. The app path is a fallback if the share name has no hint.
  const fromShare = purposeOfName(path.basename(share.name));
  if (fromShare !== null) return { purpose: fromShare, matchedBy: "share-name" };
  const fromPath = purposeOfName(path.basename(appPath));
  return fromPath === null ? null : { purpose: fromPath, matchedBy: "path-name" };
}

export function suggestStorageRoots(
  roots: readonly MountRoot[],
  options: StorageSuggestionOptions = {},
): readonly StorageRootSuggestion[] {
  const best = new Map<StoragePurpose, ScoredCandidate>();

  for (const root of roots) {
    // Only an identified share on a mount that outlives the container can be a
    // library root, no matter how the folder is named.
    if (root.share === undefined || root.ephemeral) continue;

    const hint = storagePurposeHint(root.share, root.path);
    if (hint === null) continue;
    const { purpose, matchedBy } = hint;

    const configured = options.configured?.[purpose];
    // A suggestion never replaces a root the person already chose. Blank is an
    // absent setting, not a path that happens to dislike spaces.
    if (typeof configured === "string" && configured.trim().length > 0 && configured !== root.path) {
      continue;
    }

    const candidate: ScoredCandidate = {
      purpose,
      root,
      share: root.share,
      matchedBy,
      score: (root.writable ? 2 : 0) + (matchedBy === "share-name" ? 1 : 0) + (root.mount ? 1 : 0),
    };
    const current = best.get(purpose);
    if (current === undefined || beats(candidate, current)) best.set(purpose, candidate);
  }

  const suggestions: StorageRootSuggestion[] = [];
  for (const purpose of PURPOSE_ORDER) {
    const candidate = best.get(purpose);
    if (candidate === undefined) continue;
    const mountTarget = mountTargetOf(candidate.root.path, roots);
    suggestions.push({
      purpose,
      path: candidate.root.path,
      source: candidate.root.source ?? sourceOf(candidate.share),
      share: candidate.share,
      mountTarget,
      writable: candidate.root.writable,
      readOnly: !candidate.root.writable,
      matchedBy: candidate.matchedBy,
      reason: reasonFor(candidate, mountTarget),
    });
  }
  return suggestions;
}
