/**
 * Online re-search for one title in the review queue.
 *
 * Unlike a refresh this never writes subject metadata or accepts an identity:
 * it records fresh pending candidates and leaves the person to decide.
 * `metadata-refresh.ts` re-exports the entry point and its shapes.
 */

import type { MediaType } from "../domain.js";
import type { ScreenMetadataService, ScreenSearchCandidate } from "../metadata/screen.js";
import type { MetadataCandidateInput } from "./catalog.js";
import { messageOf } from "../errors.js";

export interface MetadataResearchDeps {
  readonly screen: ScreenMetadataService | null | (() => ScreenMetadataService | null);
  readonly addCandidates: (candidates: readonly MetadataCandidateInput[]) => number;
  readonly now: () => string;
}

export interface MetadataResearchOptions {
  readonly catalogKey: string;
  readonly mediaType: MediaType;
  readonly subjectName: string;
  readonly query: string;
  readonly year: number | null;
  readonly limit: number;
  readonly dryRun: boolean;
}

export interface MetadataResearchResult {
  readonly catalogKey: string;
  readonly provider: "tmdb" | null;
  readonly query: string;
  readonly year: number | null;
  readonly candidates: readonly MetadataCandidateInput[];
  readonly written: number;
  readonly warnings: readonly string[];
}

/**
 * Re-query the online provider for one title in the review queue.
 *
 * Unlike a refresh this never writes subject metadata or accepts an identity:
 * it records fresh pending candidates and leaves the person to decide. A dry run
 * reports the candidate list and writes nothing.
 */
export async function researchMetadataCandidates(
  deps: MetadataResearchDeps,
  options: MetadataResearchOptions,
): Promise<MetadataResearchResult> {
  const base = {
    catalogKey: options.catalogKey,
    query: options.query,
    year: options.year,
  };
  if (options.mediaType === "music") {
    return {
      ...base,
      provider: null,
      candidates: [],
      written: 0,
      warnings: ["online metadata re-search is available for movies and series only"],
    };
  }
  const screen = typeof deps.screen === "function" ? deps.screen() : deps.screen;
  if (screen === null) {
    return {
      ...base,
      provider: null,
      candidates: [],
      written: 0,
      warnings: ["no metadata provider is configured for online re-search"],
    };
  }
  const kind = options.mediaType === "movie" ? "movie" : "series";
  let hits: ScreenSearchCandidate[];
  try {
    hits = await screen.search(kind, options.query, options.year);
  } catch (error) {
    return {
      ...base,
      provider: "tmdb",
      candidates: [],
      written: 0,
      warnings: [
        `online metadata search failed: ${messageOf(error)}`,
      ],
    };
  }
  const at = deps.now();
  const candidates: MetadataCandidateInput[] = hits.slice(0, options.limit).map((candidate) => ({
    catalogKey: options.catalogKey,
    mediaType: options.mediaType,
    subjectName: options.subjectName,
    provider: "tmdb",
    providerId: candidate.id,
    kind: candidate.kind === "movie" ? "movie" : "series",
    name: candidate.title,
    originalTitle: candidate.originalTitle,
    overview: candidate.overview,
    posterPath: candidate.poster?.path ?? null,
    year: candidate.year,
    score: candidate.score,
    source: "online",
    evidence: { query: options.query, year: options.year, research: true },
    createdAt: at,
  }));
  const written = options.dryRun ? 0 : deps.addCandidates(candidates);
  return { ...base, provider: "tmdb", candidates, written, warnings: [] };
}
