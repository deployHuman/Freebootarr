/**
 * Radio settings helpers owned by the dashboard.
 *
 * The server owns validation and source routing; this module only resolves the
 * suggestion the picker sends as its country/language filter. The browser's
 * locale is a suggestion, never a stored value.
 */

import { browserLocaleSuggestion } from "./locale";

export type RadioLocaleOrigin = "radio" | "discover" | "browser" | null;

export interface RadioLocaleSuggestion {
  readonly country: string;
  readonly language: string;
  readonly countryOrigin: RadioLocaleOrigin;
  readonly languageOrigin: RadioLocaleOrigin;
}

export interface RadioLocaleInput {
  readonly radioCountry: string;
  readonly radioLanguage: string;
  readonly discoverRegion: string;
  readonly discoverLanguage: string;
}

const REGION = /^[A-Z]{2}$/;
const LANGUAGE = /^[a-z]{2,3}$/;

function regionOf(value: string): string {
  const upper = value.trim().toUpperCase();
  return REGION.test(upper) ? upper : "";
}

function languageOf(value: string): string {
  const primary = value.trim().split("-")[0]?.toLowerCase() ?? "";
  return LANGUAGE.test(primary) ? primary : "";
}

export function suggestRadioLocale(
  input: RadioLocaleInput,
  browser: { readonly region: string | null; readonly language: string | null } = browserLocaleSuggestion(),
): RadioLocaleSuggestion {
  const radioCountry = regionOf(input.radioCountry);
  const discoverRegion = regionOf(input.discoverRegion);
  const browserRegion = regionOf(browser.region ?? "");

  const radioLanguage = languageOf(input.radioLanguage);
  const discoverLanguage = languageOf(input.discoverLanguage);
  const browserLanguage = languageOf(browser.language ?? "");

  const country = radioCountry || discoverRegion || browserRegion;
  const countryOrigin: RadioLocaleOrigin =
    radioCountry.length > 0
      ? "radio"
      : discoverRegion.length > 0
        ? "discover"
        : browserRegion.length > 0
          ? "browser"
          : null;

  const language = radioLanguage || discoverLanguage || browserLanguage;
  const languageOrigin: RadioLocaleOrigin =
    radioLanguage.length > 0
      ? "radio"
      : discoverLanguage.length > 0
        ? "discover"
        : browserLanguage.length > 0
          ? "browser"
          : null;

  return { country, language, countryOrigin, languageOrigin };
}

export function originText(origin: RadioLocaleOrigin): string {
  if (origin === "radio") return "Radio evidence settings";
  if (origin === "discover") return "Discover settings";
  if (origin === "browser") return "your browser";
  return "no preference";
}
