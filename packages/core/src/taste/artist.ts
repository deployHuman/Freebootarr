/**
 * One artist saved in the taste.
 *
 * The id is identity and the name is a display fact captured beside it. The
 * name is stored so the page can draw a saved list without a provider lookup;
 * it never joins, compares or decides anything. A renamed artist therefore
 * shows the name from the last lookup until a refresh, while the id keeps
 * pointing at the same subject.
 *
 * The class owns the accepted shape — role, canonical id, trimmed text — so the
 * settings-era string lists do not grow a second vocabulary when the table and
 * the HTTP route both need to name an entry.
 */

import { normaliseMbid } from "./mbid.js";

export const TASTE_ARTIST_ROLES = ["seed", "blocked"] as const;
export type TasteArtistRole = (typeof TASTE_ARTIST_ROLES)[number];

export function isTasteArtistRole(value: unknown): value is TasteArtistRole {
  return typeof value === "string" && (TASTE_ARTIST_ROLES as readonly string[]).includes(value);
}

/** What a caller may supply when saving an artist. */
export interface TasteArtistInput {
  readonly role: TasteArtistRole;
  readonly mbid: string;
  readonly name?: string | null;
  readonly disambiguation?: string | null;
}

/** Display text or null: a blank string is "no name", not a nameless name. */
function displayText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length === 0 ? null : text;
}

export class TasteArtist {
  readonly role: TasteArtistRole;
  /** Canonical 8-4-4-4-12 lowercase form; the identity. */
  readonly mbid: string;
  /** The provider's name at the last lookup, or null when it was never resolved. */
  readonly name: string | null;
  /** The provider's disambiguation, kept so two same-named artists differ. */
  readonly disambiguation: string | null;

  constructor(input: TasteArtistInput) {
    if (!isTasteArtistRole(input.role)) {
      throw new TypeError(`role must be one of ${TASTE_ARTIST_ROLES.join(", ")}`);
    }
    const mbid = normaliseMbid(input.mbid);
    if (mbid === "") {
      throw new TypeError(`mbid must be a canonical MusicBrainz artist id (got "${input.mbid}")`);
    }
    this.role = input.role;
    this.mbid = mbid;
    this.name = displayText(input.name);
    this.disambiguation = displayText(input.disambiguation);
  }

  /** What a saved row reads as when the provider has never named it. */
  get displayName(): string {
    return this.name ?? this.mbid;
  }

  /**
   * The same identity with refreshed display facts. A blank fact never erases
   * one already stored: a partial resolve is not a rename.
   */
  withFacts(name: string | null | undefined, disambiguation?: string | null): TasteArtist {
    return new TasteArtist({
      role: this.role,
      mbid: this.mbid,
      name: displayText(name) ?? this.name,
      disambiguation: displayText(disambiguation) ?? this.disambiguation,
    });
  }

  withRole(role: TasteArtistRole): TasteArtist {
    return new TasteArtist({
      role,
      mbid: this.mbid,
      name: this.name,
      disambiguation: this.disambiguation,
    });
  }
}
