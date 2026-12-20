/** Taste: preferred genres, seed and blocked artists, and what a write changed. */

/** Taste routes. Mirrors `packages/server/src/taste.ts` and the core view. */
export type TasteGenreOrigin = "default" | "extra";

export interface TasteGenreView {
  /** Canonical name — the key in the stored `preferred_genres` map. */
  genre: string;
  weight: number;
  origin: TasteGenreOrigin;
}

export interface GenreCatalogueGroup {
  /** Stable slug; the label is display text. */
  id: string;
  label: string;
  genres: string[];
}

/** One saved artist: the id plus the display facts captured with it. */
export interface TasteArtistEntry {
  role: "seed" | "blocked";
  mbid: string;
  /** Null only until a lookup has named the id. */
  name: string | null;
  disambiguation: string | null;
}

export interface TastePayload {
  genres: TasteGenreView[];
  seedArtists: TasteArtistEntry[];
  blockedArtists: TasteArtistEntry[];
  extraGenres: string[];
  excludeGenres: string[];
  genreTopN: number;
  catalogue: GenreCatalogueGroup[];
}

/** Every taste write answers with the changed settings keys and the whole view. */
export interface TasteChangedResponse extends TastePayload {
  changed: string[];
}

/** A `PATCH /api/taste/genres` answer: the same view, under its own name. */
export type TasteGenreWriteResponse = TasteChangedResponse;

export interface TasteArtistCandidate {
  mbid: string;
  /** Null only when a resolve pass could not name the id. */
  name: string | null;
  sortName?: string | null;
  disambiguation?: string | null;
  type?: string | null;
  score?: number | null;
  confidence?: number | null;
  provider?: string;
  /** The alias the query matched, when it was not the canonical name. */
  matchedAlias?: string | null;
  country?: string | null;
  area?: string | null;
  beginArea?: string | null;
  lifeSpan?: { begin: string | null; end: string | null; ended: boolean } | null;
  gender?: string | null;
  tags?: string[];
  genres?: string[];
  imageUrl?: string | null;
  /** The artist's MusicBrainz page, for facts this route does not carry. */
  profileUrl?: string | null;
  missing?: boolean;
  error?: string;
}

export interface TasteArtistLookupResponse {
  provider: string;
  artists: TasteArtistCandidate[];
  /** Present when the provider is unconfigured; the artists list is then empty. */
  unavailable?: string;
}

export interface TasteArtistDetailsResponse {
  artist: TasteArtistCandidate;
}

export interface TasteArtistImage {
  name: string;
  /** An https URL on the provider's image CDN. */
  url: string;
}

export interface TasteArtistImagesResponse {
  provider: string;
  images: TasteArtistImage[];
}

export interface TasteArtistListResponse {
  seed_artists: TasteArtistEntry[];
  blocked_artists: TasteArtistEntry[];
}

export interface TasteArtistWriteResponse extends TasteArtistListResponse {
  added?: boolean;
  /** True when a repeated save refreshed the stored name/disambiguation. */
  updated?: boolean;
  removed?: boolean;
  artist?: TasteArtistEntry;
}

/** The review queue's status vocabulary; mirrors `taste/candidates.ts`. */
export type TasteCandidateStatus = "pending" | "accepted" | "rejected" | "ignored";

export type TasteCandidateRelation =
  | "new"
  | "accepted"
  | "in-taste"
  | "blocked"
  | "rejected"
  | "ignored";

export interface TasteCandidateEvidence {
  userId: string;
  itemId: string;
  itemType: string;
  itemName: string;
  albumName: string | null;
  observedAt: string;
}

export interface TasteCandidate {
  id: number;
  source: string;
  instanceId: string;
  mediaType: "music" | "movie" | "tv";
  subjectKind: "artist" | "movie" | "series";
  provider: string;
  subjectId: string;
  catalogKey?: string | null;
  posterUrl?: string | null;
  /** The MusicBrainz artist id for a music candidate; null otherwise. */
  mbid: string | null;
  name: string | null;
  disambiguation: string | null;
  status: TasteCandidateStatus;
  relation: TasteCandidateRelation;
  reason: string | null;
  createdAt: string;
  updatedAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  evidence: TasteCandidateEvidence[];
}

export interface TasteInboxResponse {
  candidates: TasteCandidate[];
  counts: Record<string, number>;
  relations: Record<string, number>;
  mediaCounts: Record<string, number>;
  page?: { limit: number; offset: number; total: number; returned: number };
}

export interface TasteCandidateDecisionResponse {
  candidate: TasteCandidate;
  changed: boolean;
  counts: Record<string, number>;
}

/** The unresolved favourite shapes a sync reports; they are not candidates. */
export interface UnresolvedFavourite {
  itemId: string;
  itemType: string;
  itemName: string;
  mediaType: "music" | "movie" | "tv";
  artistName: string | null;
  reason: "missing-mbid" | "missing-provider-id" | "various-artists";
}

export interface FavouriteSyncResult {
  source: string;
  instanceId: string;
  userId: string;
  dryRun: boolean;
  considered: number;
  resolved: number;
  unresolved: UnresolvedFavourite[];
  candidates: number;
  pending: number;
  accepted: number;
  rejected: number;
  ignored: number;
  alreadySeed: number;
  alreadyBlocked: number;
  evidence: number;
}

export interface FavouriteSyncResponse {
  sync: FavouriteSyncResult;
}
