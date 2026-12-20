/**
 * MusicBrainz release resolution for a music album: one release, never a guess
 * between editions. A hint is tried directly; otherwise candidates are ranked
 * and score-checked, and ambiguity goes to review.
 */

import { messageOf } from "../errors.js";
import {
  isRetryableProviderError,
  type ProviderCandidate,
} from "../metadata/types.js";
import type { ProviderBlockReason } from "../persist/provider-blocks.js";
import type { Settings } from "../settings/specs.js";
import {
  parseMusicBrainzRelease,
  rankMusicReleaseCandidates,
  scoreReleaseMetadata,
  type MusicAlbumQuery,
  type MusicBrainzReleaseMetadata,
  type MusicFileTagFacts,
} from "./music-metadata.js";
import { tracklistsEquivalent } from "./music-enrich-facts.js";
import { providerOutageOf, type MusicEnrichProvider } from "./music-enrich-provider.js";
import type { MusicEnrichReviewCandidate } from "./music-enrich-result.js";

export interface MusicEnrichAlbumInput {
  readonly catalogKey: string;
  readonly root: string;
  readonly settings: Settings;
  readonly provider: MusicEnrichProvider;
  readonly dryRun: boolean;
  readonly runId: string;
  readonly actor: string;
  readonly at: string;
  readonly files?: readonly string[];
  readonly releaseMbidHint?: string | null;
}

export async function resolveReleaseMetadata(
  input: MusicEnrichAlbumInput,
  _facts: readonly MusicFileTagFacts[],
  query: MusicAlbumQuery,
  hint: string | null,
): Promise<
  | { readonly kind: "resolved"; readonly metadata: MusicBrainzReleaseMetadata; readonly note: string | null }
  | { readonly kind: "review"; readonly reason: string; readonly candidates: readonly MusicEnrichReviewCandidate[] }
  | {
      readonly kind: "failed";
      readonly reason: string;
      readonly retryable: boolean;
      readonly outage: ProviderBlockReason | null;
    }
> {
  const parse = (raw: unknown): MusicBrainzReleaseMetadata | null => parseMusicBrainzRelease(raw);
  const toleranceMs = input.settings.library.track_duration_tolerance_ms;
  if (hint !== null) {
    try {
      const raw = await input.provider.lookupRelease(hint);
      if (raw !== null) {
        const metadata = parse(raw);
        if (metadata !== null) return { kind: "resolved", metadata, note: null };
        return { kind: "review", reason: `MusicBrainz release ${hint} has no playable track list`, candidates: [] };
      }
    } catch (error) {
      return {
        kind: "failed",
        reason: `MusicBrainz lookup failed: ${messageOf(error)}`,
        retryable: isRetryableProviderError(error),
        outage: providerOutageOf(error),
      };
    }
  }
  if (query.album === null) {
    return { kind: "review", reason: "the album title could not be read from the files", candidates: [] };
  }
  let candidates: readonly ProviderCandidate[];
  try {
    candidates = await input.provider.searchReleases({
      artist: query.artist,
      album: query.album,
      limit: 8,
    });
  } catch (error) {
    return {
      kind: "failed",
      reason: `MusicBrainz search failed: ${messageOf(error)}`,
      retryable: isRetryableProviderError(error),
      outage: providerOutageOf(error),
    };
  }
  const ranked = rankMusicReleaseCandidates(candidates, query).slice(0, 3);
  if (ranked.length === 0) {
    return { kind: "review", reason: "no MusicBrainz release matched the artist and album", candidates: [] };
  }
  const looked: {
    readonly candidate: ProviderCandidate;
    readonly metadata: MusicBrainzReleaseMetadata;
    readonly score: number;
  }[] = [];
  const audit: MusicEnrichReviewCandidate[] = [];
  for (const entry of ranked) {
    let raw: unknown;
    try {
      raw = await input.provider.lookupRelease(entry.candidate.providerId);
    } catch (error) {
      return {
        kind: "failed",
        reason: `MusicBrainz lookup failed: ${messageOf(error)}`,
        retryable: isRetryableProviderError(error),
        outage: providerOutageOf(error),
      };
    }
    if (raw === null) continue;
    const metadata = parse(raw);
    if (metadata === null) continue;
    const score =
      scoreReleaseMetadata(metadata, query) +
      (metadata.status?.toLowerCase() === "official" ? 1 : 0);
    looked.push({ candidate: entry.candidate, metadata, score });
    audit.push({
      releaseId: metadata.releaseId,
      title: metadata.title,
      artist: metadata.artist,
      date: metadata.date,
      trackCount: metadata.trackCount,
      score,
    });
  }
  looked.sort(
    (left, right) =>
      right.score - left.score || left.metadata.releaseId.localeCompare(right.metadata.releaseId),
  );
  const auditSorted = [...audit].sort((left, right) => right.score - left.score);
  if (looked.length === 0) {
    return { kind: "review", reason: "the matching MusicBrainz releases could not be read", candidates: [] };
  }
  const top = looked[0] as (typeof looked)[number];
  const second = looked[1];
  if (second !== undefined && second.score === top.score) {
    const equivalent = looked
      .filter((entry) => entry.score === top.score)
      .every((entry) => tracklistsEquivalent(top.metadata, entry.metadata, toleranceMs));
    if (!equivalent) {
      return {
        kind: "review",
        reason: "several MusicBrainz releases match with different track lists",
        candidates: auditSorted,
      };
    }
    // Same content on several editions: pick the earliest dated edition.
    const official = looked
      .filter((entry) => entry.score === top.score && entry.metadata.status?.toLowerCase() === "official");
    const pool = official.length > 0 ? official : looked.filter((entry) => entry.score === top.score);
    const chosen = [...pool].sort((left, right) =>
      (left.metadata.date ?? "9999").localeCompare(right.metadata.date ?? "9999"),
    )[0] as (typeof looked)[number];
    return { kind: "resolved", metadata: chosen.metadata, note: "equivalent editions; chose the earliest" };
  }
  if (second !== undefined && top.score - second.score < 2) {
    const near = looked.filter((entry) => top.score - entry.score < 2);
    const equivalent = near.every(
      (entry) =>
        entry === top || tracklistsEquivalent(top.metadata, entry.metadata, toleranceMs),
    );
    if (!equivalent) {
      return {
        kind: "review",
        reason: "the MusicBrainz release match is not decisive",
        candidates: auditSorted,
      };
    }
    return {
      kind: "resolved",
      metadata: top.metadata,
      note: "equivalent editions; chose the highest-scoring",
    };
  }
  return { kind: "resolved", metadata: top.metadata, note: null };
}
