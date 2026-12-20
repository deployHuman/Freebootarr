/** The sparse setting that holds the display time zone. */
export const TIMEZONE_SETTING_KEY = "general.timezone";

/**
 * The visitor's own IANA time zone, as the browser reports it.
 *
 * The server sees no browser headers that name a zone, so the browser is the
 * only authority for this value. Returning null rather than guessing lets a
 * caller leave the stored setting alone.
 */
export function browserTimeZone(): string | null {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof zone !== "string" || zone.trim().length === 0) return null;
    // Same authority as the server validator: a name Intl cannot format must
    // never be sent to the settings route.
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return null;
  }
}
