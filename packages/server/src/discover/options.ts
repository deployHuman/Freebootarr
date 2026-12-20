import type { ServerResponse } from "node:http";
import {
  isValidLanguageTag,
  isValidRegion,
  LANGUAGE_OPTIONS,
  languageName,
  REGION_OPTIONS,
  regionName,
  type LocaleOption,
} from "@freebootarr/core";
import { isRecord, send } from "../http.js";
import type { DiscoverDeps } from "./deps.js";

function sortLocaleOptions(options: readonly LocaleOption[]): LocaleOption[] {
  return [...options].sort(
    (left, right) => left.name.localeCompare(right.name) || left.code.localeCompare(right.code),
  );
}

function mergeRegionOptions(payload: unknown): readonly LocaleOption[] {
  if (!Array.isArray(payload)) return REGION_OPTIONS;
  const byCode = new Map(REGION_OPTIONS.map((option) => [option.code, option]));
  for (const entry of payload) {
    if (!isRecord(entry)) continue;
    const code = typeof entry.iso_3166_1 === "string" ? entry.iso_3166_1.trim() : "";
    if (!isValidRegion(code)) continue;
    const name =
      typeof entry.english_name === "string" && entry.english_name.trim().length > 0
        ? entry.english_name.trim()
        : regionName(code);
    byCode.set(code, { code, name });
  }
  return sortLocaleOptions([...byCode.values()]);
}

function mergeLanguageOptions(payload: unknown): readonly LocaleOption[] {
  if (!Array.isArray(payload)) return LANGUAGE_OPTIONS;
  const byCode = new Map(LANGUAGE_OPTIONS.map((option) => [option.code, option]));
  for (const entry of payload) {
    if (typeof entry !== "string" || !isValidLanguageTag(entry)) continue;
    byCode.set(entry, { code: entry, name: languageName(entry) });
  }
  return sortLocaleOptions([...byCode.values()]);
}

/**
 * The region and language pickers' vocabularies. The static union is always
 * available; a configured TMDB provider refreshes names and translation tags
 * through the provider's own cache, and an unavailable provider falls back
 * without turning the Settings page into an error.
 */
export async function handleOptions(response: ServerResponse, deps: DiscoverDeps): Promise<void> {
  let regions: readonly LocaleOption[] = REGION_OPTIONS;
  let languages: readonly LocaleOption[] = LANGUAGE_OPTIONS;
  let source: "builtin" | "tmdb" = "builtin";
  const tmdb = deps.tmdb();
  if (tmdb !== null) {
    const [countries, translations] = await Promise.allSettled([
      tmdb.screenCountries(),
      tmdb.screenPrimaryTranslations(),
    ]);
    if (countries.status === "fulfilled") {
      regions = mergeRegionOptions(countries.value);
      source = "tmdb";
    }
    if (translations.status === "fulfilled") {
      languages = mergeLanguageOptions(translations.value);
      source = "tmdb";
    }
  }
  send(response, 200, { regions, languages, source });
}
