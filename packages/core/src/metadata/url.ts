/**
 * The provider URL a person copies out of a browser.
 *
 * A MusicBrainz entity URL carries the provider, the kind and the id, so it is
 * a complete subject reference: nobody should have to translate
 * `https://musicbrainz.org/release/<uuid>` into a bare id and pick a kind from
 * a dropdown. Only the two hosts MusicBrainz serves are accepted, the scheme
 * must be https, and the id must be a UUID — a URL that names a search page or
 * a collection is not an identity.
 *
 * The parser is deliberately strict and returns null rather than guessing:
 * a caller turns that into a refusal with a reason, and a URL for a kind the
 * target cannot hold (an artist URL added to a release domain) is refused by
 * its own check, not silently retyped.
 */

import { isSubjectKind, type SubjectKind } from "./types.js";

/** The hosts MusicBrainz answers on; `www.` is the one people copy. */
export const MUSICBRAINZ_URL_HOSTS = ["musicbrainz.org", "www.musicbrainz.org"] as const;

/** Path segment to subject kind. `/area/` and `/place/` are not identity kinds here. */
const URL_KINDS: Readonly<Record<string, SubjectKind>> = {
  artist: "artist",
  release: "release",
  "release-group": "release-group",
  recording: "recording",
  work: "work",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ProviderSubjectUrl {
  /** The provider the URL names. Only MusicBrainz serves a URL we accept today. */
  readonly provider: "musicbrainz";
  readonly kind: SubjectKind;
  readonly providerId: string;
}

/**
 * Parse a provider URL into a subject reference, or null when it is not one.
 *
 * Query strings and fragments are ignored: they do not change the entity, and
 * a copied URL often carries a tracking query. A trailing slash is fine; a
 * third path segment (`/release/<id>/discids`) is not, because that page names
 * a different thing.
 */
export function parseProviderUrl(text: string): ProviderSubjectUrl | null {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (!(MUSICBRAINZ_URL_HOSTS as readonly string[]).includes(url.hostname.toLowerCase())) return null;

  const segments = url.pathname.split("/").filter((segment) => segment.length > 0);
  if (segments.length !== 2) return null;

  const kind = URL_KINDS[segments[0] ?? ""];
  if (kind === undefined || !isSubjectKind(kind)) return null;

  const providerId = segments[1] ?? "";
  if (!UUID.test(providerId)) return null;

  return { provider: "musicbrainz", kind, providerId: providerId.toLowerCase() };
}
