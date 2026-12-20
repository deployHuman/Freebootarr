/**
 * OpenSubtitles language vocabulary mapping.
 *
 * The API accepts lowercase language codes and returns its own codes; most are
 * ISO 639-1 (`en`, `sv`) and a few regional variants have names of their own
 * (`pt-PT`, `zh-CN`, `es-MX`). The mapping is one table so a stored BCP-47
 * setting and an API code cannot drift apart.
 */

import { baseLanguage, normalizeLanguageTag } from "./types.js";

const TO_PROVIDER: Readonly<Record<string, string>> = {
  "pt-br": "pt-br",
  "pt-pt": "pt-pt",
  "zh-cn": "zh-cn",
  "zh-tw": "zh-tw",
  "zh-hans": "zh-cn",
  "zh-hant": "zh-tw",
  "es-mx": "es-mx",
  "es-419": "es-mx",
};

const FROM_PROVIDER: Readonly<Record<string, string>> = {
  "pt-br": "pt-BR",
  "pt-pt": "pt-PT",
  "zh-cn": "zh-CN",
  "zh-tw": "zh-TW",
  "es-mx": "es-MX",
  // Older codes Bazarr still notes for regional Portuguese.
  pob: "pt-BR",
  zht: "zh-TW",
};

export function toOpenSubtitlesLanguage(tag: string): string {
  const normalized = normalizeLanguageTag(tag);
  if (normalized.length === 0) return "";
  return TO_PROVIDER[normalized] ?? baseLanguage(normalized);
}

export function fromOpenSubtitlesLanguage(code: string): string {
  const normalized = normalizeLanguageTag(code);
  if (normalized.length === 0) return "";
  const mapped = FROM_PROVIDER[normalized];
  if (mapped !== undefined) return mapped;
  return baseLanguage(normalized);
}

/** The base language sidecar filename both Plex and Jellyfin recognise. */
export function sidecarLanguage(tag: string): string {
  return baseLanguage(tag);
}
