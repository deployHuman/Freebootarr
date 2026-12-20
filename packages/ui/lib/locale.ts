/**
 * Region and language picker helpers.
 *
 * The server publishes the vocabularies; the browser contributes only what it
 * actually knows: its own preferred locale, as a pinned suggestion, and the
 * `Intl` APIs that canonicalise tags and format display names.
 */

export const LOCALE_KINDS = {
  region: "region",
  language: "language",
} as const;

export type LocaleKind = (typeof LOCALE_KINDS)[keyof typeof LOCALE_KINDS];

export const LOCALE_OPTIONS_ROUTE = "/api/discover/options";
export const LOCALE_OPTIONS_TTL_MS = 10 * 60_000;
export const LOCALE_EMPTY_LABEL = "TMDB default (no region)";
export const BROWSER_SUGGESTION_SUFFIX = " (your browser)";

export interface BrowserLocaleSuggestion {
  readonly region: string | null;
  readonly language: string | null;
}

function stringValues(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function candidateLocales(): string[] {
  const candidates: string[] = [];
  if (typeof navigator !== "undefined") {
    candidates.push(...stringValues(navigator.languages));
    if (typeof navigator.language === "string") candidates.push(navigator.language);
  }
  try {
    candidates.push(Intl.DateTimeFormat().resolvedOptions().locale);
  } catch {
    // A runtime without resolvedOptions simply offers no extra suggestion.
  }
  return candidates.filter((candidate) => candidate.trim().length > 0);
}

/**
 * The visitor's locale as a region and a language-region tag.
 *
 * `sv` is maximized to likely subtags so the region suggestion is `SE` rather
 * than blank; an explicit region always wins over the likely one.
 */
export function browserLocaleSuggestion(): BrowserLocaleSuggestion {
  for (const raw of candidateLocales()) {
    try {
      const canonical = Intl.getCanonicalLocales(raw)[0];
      if (canonical === undefined) continue;
      const locale = new Intl.Locale(canonical);
      const region = locale.region ?? locale.maximize().region ?? null;
      const language = locale.language;
      const languageTag =
        language.length === 0 ? null : region === null ? language : `${language}-${region}`;
      return { region, language: languageTag };
    } catch {
      // Ignore one malformed browser preference and try the next.
    }
  }
  return { region: null, language: null };
}

/** The bare English display name for a code, falling back to the code itself. */
export function localeDisplayName(kind: LocaleKind, code: string): string {
  try {
    const type = kind === LOCALE_KINDS.region ? "region" : "language";
    const names = new Intl.DisplayNames(["en"], {
      type,
      fallback: "code",
      ...(type === "language" ? { languageDisplay: "standard" as const } : {}),
    });
    return names.of(code) ?? code;
  } catch {
    return code;
  }
}

/** `Sweden (SE)` for regions; `Swedish (Sweden) — sv-SE` for language tags. */
export function localeOptionLabel(kind: LocaleKind, code: string, name?: string): string {
  const shown =
    name !== undefined && name.trim().length > 0 ? name.trim() : localeDisplayName(kind, code);
  if (shown === code) return code;
  return kind === LOCALE_KINDS.region ? `${shown} (${code})` : `${shown} — ${code}`;
}
