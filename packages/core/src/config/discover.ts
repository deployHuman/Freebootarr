import { num, en, bool, regionOf, languageOf, scopedTo, inGroup, DISCOVER_SETTING_KEYS, SETTINGS_GROUPS } from "./spec.js";
import { DEFAULT_LANGUAGE_TAG } from "../locales.js";

/**
 * Screen discovery shelves: what the Discover → New page asks TMDB for and
 * how a television show becomes wanted. Network discovery lives separately
 * under `discovery`; these are the media-catalogue knobs.
 */
export const discover = Object.freeze({
  region: regionOf(
    DISCOVER_SETTING_KEYS.region,
    "",
    "Two-letter ISO 3166-1 region for release dates and cinema windows in Discover. Blank lets TMDB use its own default.",
    true,
  ),
  language: inGroup(
    SETTINGS_GROUPS.tmdb,
    languageOf(
      DISCOVER_SETTING_KEYS.language,
      DEFAULT_LANGUAGE_TAG,
      "Language TMDB returns media titles, overviews and genres in for Discover and metadata lookups. Defaults to English (en-US); it does not change the dashboard interface and never changes how indexers search, which always uses the title's original name.",
    ),
  ),
  displayOriginalTitles: inGroup(
    SETTINGS_GROUPS.tmdb,
    bool(
      DISCOVER_SETTING_KEYS.displayOriginalTitles,
      false,
      "Show each movie or show's original-language title in Discover instead of the localized title; overviews and other metadata keep the selected language. Does not affect indexer searches, which always use the original title.",
    ),
  ),
  tmdbRequestIntervalMs: inGroup(
    SETTINGS_GROUPS.tmdb,
    num(
      DISCOVER_SETTING_KEYS.tmdbRequestIntervalMs,
      100,
      0,
      10_000,
      "Serial spacing for every TMDB request. TMDB permits a much faster rate than MusicBrainz, which keeps its own spacing.",
      "milliseconds",
      true,
    ),
  ),
  shelfSize: num(
    DISCOVER_SETTING_KEYS.shelfSize,
    20,
    1,
    50,
    "Most cards one Discover overview shelf keeps after filtering and the cap on music recommendations; paged shelf browsing reads one TMDB page (20) at a time.",
    "count",
    true,
  ),
  snapshotTtlMs: num(
    DISCOVER_SETTING_KEYS.snapshotTtlMs,
    10 * 60_000,
    0,
    24 * 60 * 60_000,
    "How long one process may reuse a fetched shelf before asking TMDB again.",
    "milliseconds",
    true,
  ),
  tvWant: scopedTo(
    "tv",
    inGroup(
      SETTINGS_GROUPS.tvWant,
      en<"latest" | "all">(
        DISCOVER_SETTING_KEYS.tvWant,
        "latest",
        ["latest", "all"],
        "What Want does for a TV show by default: latest aired season plus future tracking, or every aired season.",
      ),
    ),
  ),
  newSeriesDays: num(
    DISCOVER_SETTING_KEYS.newSeriesDays,
    90,
    7,
    365,
    "How far ahead the New series shelf looks for first air dates.",
    "days",
    true,
  ),
});
