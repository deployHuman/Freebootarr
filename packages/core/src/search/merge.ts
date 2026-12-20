/**
 * The merge rules, stated once because a decision record has to defend them.
 *
 * **Anchor.** The copy from the indexer with the most seeders. Usenet has no
 * swarm, so every copy ties at "unknown" and the tie-break decides: earliest
 * publish date, then indexer id, then guid. The anchor supplies the title, the
 * download link and the magnet, because it is the copy a grab would resolve.
 *
 * **Seeders and peers.** The anchor's, which is the maximum among the copies.
 * Never summed and never averaged: the same swarm counted twice is still one
 * swarm.
 *
 * **Publish date.** The earliest known one across every copy — the first time
 * the release appeared anywhere. Unknown loses to known; nothing is averaged.
 *
 * **Size.** A known size beats an unknown one; among known values the anchor's
 * wins, because every copy claims the same release and the anchor is the copy
 * that would be downloaded. Averaging two measurements of one artefact would
 * invent a third size that no indexer ever reported.
 *
 * **Identity.** A candidate's id is `<originIndexerId>:<guid>`, and the merged
 * release's `id` is the same string: the unqualified id is only unique inside
 * one indexer, and this candidate crosses indexers.
 */

import type { Release } from "../indexers/index.js";
import { identityKeyOf } from "./identity.js";
import type {
  CandidateOffering,
  IndexerIdentity,
  SearchCandidate,
} from "./types.js";

export interface IndexerCopy {
  readonly indexer: IndexerIdentity;
  readonly release: Release;
}

interface Grouped {
  readonly key: SearchCandidate["key"];
  /** A group is created with its first copy, so it is never empty. */
  readonly copies: [IndexerCopy, ...IndexerCopy[]];
}

/** Code-unit order, so a tie-break never changes with the host's locale. */
function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Unknown is below any known count, never zero. */
function seedersOf(release: Release): number {
  return typeof release.seeders === "number" && Number.isFinite(release.seeders)
    ? Math.floor(release.seeders)
    : -1;
}

function publishedMs(release: Release): number | null {
  if (release.publishedAt === null) return null;
  const parsed = Date.parse(release.publishedAt);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Most seeders, then earliest date, then indexer id and guid: a total order. */
function compareAnchor(left: IndexerCopy, right: IndexerCopy): number {
  const bySeeders = seedersOf(right.release) - seedersOf(left.release);
  if (bySeeders !== 0) return bySeeders;

  const leftAt = publishedMs(left.release);
  const rightAt = publishedMs(right.release);
  if (leftAt !== rightAt) {
    if (leftAt === null) return 1;
    if (rightAt === null) return -1;
    return leftAt - rightAt;
  }

  return (
    compareText(left.indexer.id, right.indexer.id) ||
    compareText(left.release.guid, right.release.guid) ||
    compareText(left.release.downloadUrl, right.release.downloadUrl)
  );
}

function sortedCopies(copies: readonly IndexerCopy[]): readonly IndexerCopy[] {
  return [...copies].sort(compareAnchor);
}

function earliestPublishedAt(copies: readonly IndexerCopy[]): string | null {
  let best: string | null = null;
  let bestMs = Number.POSITIVE_INFINITY;

  for (const copy of copies) {
    const value = copy.release.publishedAt;
    const ms = publishedMs(copy.release);
    if (value === null || ms === null) continue;
    if (best === null || ms < bestMs || (ms === bestMs && compareText(value, best) < 0)) {
      best = value;
      bestMs = ms;
    }
  }

  return best;
}

function knownSize(ordered: readonly IndexerCopy[]): number | null {
  for (const copy of ordered) {
    if (copy.release.sizeBytes !== null) return copy.release.sizeBytes;
  }
  return null;
}

function sourcesOf(ordered: readonly IndexerCopy[]): readonly CandidateOffering[] {
  const seen = new Set<string>();
  const sources: CandidateOffering[] = [];

  for (const copy of ordered) {
    const identity = `${copy.indexer.id}\u0000${copy.release.guid}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    sources.push({
      indexerId: copy.indexer.id,
      indexerName: copy.indexer.name,
      guid: copy.release.guid,
      seeders: copy.release.seeders,
      sizeBytes: copy.release.sizeBytes,
      publishedAt: copy.release.publishedAt,
    });
  }

  return sources.sort(
    (left, right) =>
      compareText(left.indexerId, right.indexerId) || compareText(left.guid, right.guid),
  );
}

function mergeGroup(group: Grouped): SearchCandidate {
  const ordered = sortedCopies(group.copies);
  // The tuple guarantees a seed, and `compareAnchor` is the same total order
  // `sortedCopies` applies, so this fold selects `ordered[0]` without an index read.
  const [first, ...rest] = group.copies;
  const anchor = rest.reduce(
    (best, copy) => (compareAnchor(copy, best) < 0 ? copy : best),
    first,
  );
  const id = `${anchor.indexer.id}:${anchor.release.guid}`;

  // Only the fields with a stated merge rule are taken from elsewhere; every
  // other field belongs to the copy a grab would resolve.
  const release: Release = {
    ...anchor.release,
    id,
    publishedAt: earliestPublishedAt(ordered),
    sizeBytes: anchor.release.sizeBytes ?? knownSize(ordered),
  };
  const sources = sourcesOf(ordered);

  return {
    id,
    key: group.key,
    release,
    origin: { indexerId: anchor.indexer.id, release: anchor.release },
    sources,
    indexerCount: sources.length,
  };
}

/**
 * Group the copies by identity tier and merge each group.
 *
 * The map key includes the tier so an infohash and a fingerprint can never
 * collide as strings. Order of arrival is irrelevant: grouping is a partition
 * and every field is chosen by a total order, so two identical inputs produce
 * one identical array.
 */
export function mergeCandidates(copies: readonly IndexerCopy[]): readonly SearchCandidate[] {
  const groups = new Map<string, Grouped>();

  for (const copy of copies) {
    const key = identityKeyOf(copy.release, copy.indexer.id);
    const mapKey = `${key.tier}\u0000${key.value}`;
    const group = groups.get(mapKey);
    if (group === undefined) groups.set(mapKey, { key, copies: [copy] });
    else group.copies.push(copy);
  }

  return [...groups.values()]
    .map(mergeGroup)
    .sort((left, right) => compareText(left.id, right.id));
}
