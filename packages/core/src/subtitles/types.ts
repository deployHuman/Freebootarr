/**
 * The subtitle provider port and its normalized vocabulary.
 *
 * Every provider — OpenSubtitles today, another source later — implements the
 * same three calls: search, download and probe. Core owns the request and
 * candidate shapes, ranking, naming and writes; an adapter owns transport,
 * authentication, provider language codes and any archive unpacking. A provider
 * handle is opaque to the service and only ever handed back to the provider
 * that produced it.
 */

import type { ProviderProbeResult } from "../metadata/types.js";

export const SUBTITLE_RUN_STATE = {
  running: "running",
  done: "done",
  failed: "failed",
} as const;
export type SubtitleRunState = (typeof SUBTITLE_RUN_STATE)[keyof typeof SUBTITLE_RUN_STATE];
export type SubtitleMediaType = "movie" | "tv";
export type SubtitlePreference = "avoid" | "allow" | "prefer";

export interface SubtitleSearchRequest {
  readonly mediaType: SubtitleMediaType;
  readonly title: string;
  readonly year: number | null;
  readonly imdbId: string | null;
  readonly tmdbId: string | null;
  readonly tvdbId: string | null;
  readonly season: number | null;
  readonly episode: number | null;
  readonly fileName: string;
  readonly fileSizeBytes: number | null;
  readonly movieHash: string | null;
  readonly languages: readonly string[];
  readonly hearingImpaired: SubtitlePreference;
  readonly forced: SubtitlePreference;
  readonly includeMachineTranslated: boolean;
  readonly includeAiTranslated: boolean;
  readonly limit: number;
}

export interface SubtitleCandidate {
  readonly provider: string;
  /** The provider's subtitle id, kept for the journal and debugging. */
  readonly providerSubtitleId: string;
  /** The provider's download handle; opaque to the service. */
  readonly providerFileId: string;
  /** The provider's own language code. */
  readonly providerLanguage: string;
  /** Canonical BCP-47 tag used for matching and naming. */
  readonly language: string;
  readonly forced: boolean;
  readonly hearingImpaired: boolean;
  readonly machineTranslated: boolean;
  readonly aiTranslated: boolean;
  readonly releaseName: string | null;
  readonly fileName: string;
  readonly hashMatch: boolean;
  readonly downloadCount: number;
  readonly ratings: number;
  readonly fromTrusted: boolean;
  /** Filled by the service's ranker. */
  readonly score: number;
  readonly reasons: readonly string[];
}

export interface SubtitleFile {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly format: "srt" | "vtt" | "ass" | "ssa" | "sub" | "idx" | "unknown";
}

export interface SubtitleDownload {
  readonly files: readonly SubtitleFile[];
  readonly remaining: number | null;
  readonly resetAt: string | null;
}

export interface SubtitleProvider {
  readonly id: string;
  readonly label: string;
  search(request: SubtitleSearchRequest): Promise<readonly SubtitleCandidate[]>;
  download(candidate: SubtitleCandidate): Promise<SubtitleDownload>;
  probe(): Promise<ProviderProbeResult>;
}

export interface SubtitleProviderAvailability {
  readonly providerId: string;
  readonly reason: string;
}

export interface SubtitleLanguageTag {
  /** Canonical BCP-47 tag as stored in settings, e.g. `sv-SE` or `en`. */
  readonly tag: string;
  /** The base language code written into a sidecar filename, e.g. `sv`. */
  readonly sidecar: string;
}

export function normalizeLanguageTag(tag: string): string {
  const trimmed = tag.trim();
  if (trimmed.length === 0) return "";
  return trimmed.toLowerCase().replace(/_/g, "-");
}

export function baseLanguage(tag: string): string {
  return normalizeLanguageTag(tag).split("-", 1)[0] ?? "";
}

export function languageMatches(requested: string, candidate: string): boolean {
  const left = normalizeLanguageTag(requested);
  const right = normalizeLanguageTag(candidate);
  if (left.length === 0 || right.length === 0) return false;
  if (left === right) return true;
  const leftBase = baseLanguage(left);
  const rightBase = baseLanguage(right);
  if (leftBase !== rightBase) return false;
  return !left.includes("-") || !right.includes("-");
}
