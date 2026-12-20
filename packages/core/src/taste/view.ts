/**
 * The read model behind the Taste page and `freebootarr taste`.
 *
 * It is derived, never stored. The page shows the taste that will actually be
 * applied — map entries and extras, minus exclusions — rather than three lists
 * a person has to hold in their head, and a caller that wants to save still
 * sends the map and the lists, not this view. Keeping the derivation here means
 * the page, the CLI and the run engine can agree on one order and one meaning
 * for weight without each re-implementing it.
 *
 * Artist entries arrive as `TasteArtist` objects rather than being read here:
 * the view stays pure, and the caller that owns the table decides when to read
 * it. The view exposes the stored display facts, so a saved list needs no
 * lookup to draw.
 */

import type { Settings } from "../settings.js";
import { activeGenres, type ActiveGenre } from "./genres.js";
import type { TasteArtist, TasteArtistRole } from "./artist.js";

/** One saved artist, as the page and the CLI receive it. */
export interface TasteArtistView {
  readonly role: TasteArtistRole;
  readonly mbid: string;
  readonly name: string | null;
  readonly disambiguation: string | null;
}

export interface TasteView {
  readonly genres: ActiveGenre[];
  readonly seedArtists: TasteArtistView[];
  readonly blockedArtists: TasteArtistView[];
  readonly extraGenres: string[];
  readonly excludeGenres: string[];
  readonly genreTopN: number;
}

function artistView(artist: TasteArtist): TasteArtistView {
  return {
    role: artist.role,
    mbid: artist.mbid,
    name: artist.name,
    disambiguation: artist.disambiguation,
  };
}

export function tasteView(settings: Settings, artists: readonly TasteArtist[]): TasteView {
  return {
    genres: activeGenres(settings.preferred_genres, settings.extra_genres, settings.exclude_genres),
    seedArtists: artists.filter((artist) => artist.role === "seed").map(artistView),
    blockedArtists: artists.filter((artist) => artist.role === "blocked").map(artistView),
    extraGenres: [...settings.extra_genres],
    excludeGenres: [...settings.exclude_genres],
    genreTopN: settings.genre_top_n,
  };
}
