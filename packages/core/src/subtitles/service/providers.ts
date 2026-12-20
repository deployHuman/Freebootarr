/**
 * Provider ordering, search requests and cross-provider candidate collection.
 */

import { promises as fs } from "node:fs";
import path from "node:path";

import { CONFIG } from "../../config/index.js";
import { messageOf } from "../../errors.js";
import type { Settings } from "../../settings/specs.js";
import { openSubtitlesHash } from "../hash.js";
import { rankSubtitleCandidates } from "../rank.js";
import {
  baseLanguage,
  type SubtitleCandidate,
  type SubtitleProvider,
  type SubtitleSearchRequest,
} from "../types.js";
import type {
  SubtitleFetchOptions,
  SubtitleServiceOptions,
  SubtitleTarget,
} from "./types.js";

export function orderedProviders(
  options: SubtitleServiceOptions,
  settings: Settings,
): SubtitleProvider[] {
  const ids =
    options.providerOrder && options.providerOrder.length > 0
      ? options.providerOrder
      : settings.subtitles.providers.length > 0
        ? settings.subtitles.providers
        : [...options.providers.keys()];
  const out: SubtitleProvider[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const provider = options.providers.get(id);
    if (provider !== undefined) out.push(provider);
  }
  return out;
}

export function selectedLanguages(options: SubtitleFetchOptions, settings: Settings): string[] {
  const configured =
    options.languages !== undefined && options.languages.length > 0
      ? options.languages
      : settings.subtitles.languages.length > 0
        ? settings.subtitles.languages
        : [baseLanguage(settings.discover.language)];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const language of configured) {
    const trimmed = language.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function buildRequest(
  target: SubtitleTarget,
  language: string,
  settings: Settings,
): SubtitleSearchRequest {
  return {
    mediaType: target.mediaType,
    title: target.title,
    year: target.year,
    imdbId: target.imdbId,
    tmdbId: target.tmdbId,
    tvdbId: target.tvdbId,
    season: target.season,
    episode: target.episode,
    fileName: path.basename(target.mediaPath),
    fileSizeBytes: null,
    movieHash: null,
    languages: [language],
    hearingImpaired: settings.subtitles.hearing_impaired,
    forced: settings.subtitles.forced,
    includeMachineTranslated: settings.subtitles.include_machine_translated,
    includeAiTranslated: settings.subtitles.include_ai_translated,
    limit: CONFIG.subtitles.searchLimit.default,
  };
}

export async function enrichRequestFile(
  request: SubtitleSearchRequest,
  mediaPath: string,
): Promise<SubtitleSearchRequest> {
  try {
    const stat = await fs.stat(mediaPath);
    if (!stat.isFile()) return request;
    const movieHash = await openSubtitlesHash(mediaPath);
    return { ...request, fileSizeBytes: stat.size, movieHash };
  } catch {
    return request;
  }
}

export async function searchAllProviders(
  providers: readonly SubtitleProvider[],
  request: SubtitleSearchRequest,
): Promise<{ candidates: SubtitleCandidate[]; errors: string[] }> {
  const candidates: SubtitleCandidate[] = [];
  const errors: string[] = [];
  for (const provider of providers) {
    try {
      const found = await provider.search(request);
      candidates.push(...found);
    } catch (error) {
      errors.push(`${provider.id}: ${messageOf(error)}`);
    }
  }
  return { candidates: rankSubtitleCandidates(candidates, request), errors };
}
