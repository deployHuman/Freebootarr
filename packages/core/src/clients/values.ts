/**
 * The value coercions every download-client adapter shares.
 *
 * The clients disagree about JSON types, not about policy: aria2, rTorrent and
 * SABnzbd spell numbers as strings, while Deluge, qBittorrent and Transmission
 * send real numbers. That is why there are two numeric readers here — a strict
 * one for the clients that send numbers and a string-coercing one for the
 * clients that do not — instead of one lenient reader that would silently
 * accept a shape each adapter previously rejected.
 */

import { ClientError } from "./types.js";

/** A string as the client sent it, or null for any other JSON type. */
export function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** A finite JSON number, never a numeric string. */
export function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** A finite number the client may have spelled as a string (aria2, rTorrent, SABnzbd). */
export function coerceNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

/** A non-negative finite number, never a numeric string. */
export function nonNegative(value: unknown): number | null {
  const number = asNumber(value);
  return number === null || number < 0 ? null : number;
}

/** A non-negative finite number the client may have spelled as a string. */
export function coerceNonNegative(value: unknown): number | null {
  const number = coerceNumber(value);
  return number === null || number < 0 ? null : number;
}

/** A non-negative subset of an already-parsed nullable number (SABnzbd). */
export function nonNegativeOf(value: number | null): number | null {
  return value === null || value < 0 ? null : value;
}

/** Clamp a fraction to 0..1; non-finite and non-positive values become 0. */
export function clampUnit(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value >= 1 ? 1 : value;
}

/** Parse a client's response body, refusing malformed JSON with a `ClientError`. */
export function parseClientJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new ClientError("unavailable", `the client sent malformed JSON for ${what}`, {
      cause: error,
    });
  }
}

/** A client's own status word joined with its error text, or null when both are blank. */
export function joinedDetail(primary: string, secondary: string): string | null {
  if (secondary.length === 0) return primary.length > 0 ? primary : null;
  return primary.length > 0 ? `${primary}: ${secondary}` : secondary;
}
