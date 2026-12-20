/**
 * The Taste surface, as the routes shape it (`packages/server/src/taste.ts`).
 *
 * `genres` is the *derived* view — map entries first, then extras, minus
 * exclusions — not the stored map. A save still sends the map whole, which is
 * why the page keeps its own draft rather than round-tripping this array.
 */
export type TasteGenreOrigin = "default" | "extra";

export interface TasteGenreView {
  genre: string;
  weight: number;
  origin: TasteGenreOrigin;
}

/** One section of the server's genre catalogue; the id is a stable slug. */
export interface GenreCatalogueGroup {
  id: string;
  label: string;
  genres: string[];
}

/** One saved artist: the id plus the display facts stored with it. */
export interface TasteArtistEntry {
  role: "seed" | "blocked";
  mbid: string;
  /** Null only until a lookup has named the id. */
  name: string | null;
  disambiguation: string | null;
}

export interface TasteResponse {
  genres: TasteGenreView[];
  seedArtists: TasteArtistEntry[];
  blockedArtists: TasteArtistEntry[];
  extraGenres: string[];
  excludeGenres: string[];
  genreTopN: number;
  lookbackDays: number;
  catalogue: GenreCatalogueGroup[];
}

/**
 * One artist the lookup returned. `name` is null when an id could not be
 * resolved: a missing artist and a provider outage look different through
 * `missing` and `error`, and neither is a reason to invent a name.
 *
 * The identity fields exist to tell same-named hits apart. They are display
 * only; nothing in the page compares or filters on them.
 */
export interface TasteArtistView {
  mbid: string;
  name: string | null;
  sortName?: string | null;
  disambiguation?: string | null;
  type?: string | null;
  score?: number | null;
  missing?: boolean;
  error?: string;
  provider?: string;
  matchedAlias?: string | null;
  country?: string | null;
  area?: string | null;
  beginArea?: string | null;
  lifeSpan?: { begin: string | null; end: string | null; ended: boolean } | null;
  gender?: string | null;
  tags?: string[];
  genres?: string[];
  imageUrl?: string | null;
  profileUrl?: string | null;
}

export interface MusicRecommendation {
  subjectId: string;
  catalogKey: string;
  title: string;
  score: number | null;
  explanation?: string | null;
  coverId: string | null;
}

export interface MusicRecommendationFeed {
  runId: string | null;
  generatedAt: string | null;
  tasteChanged?: boolean | null;
  cards: MusicRecommendation[];
}

/** A missing metadata provider is a 200 with a reason, not a failed page. */
export interface TasteArtistsResponse {
  provider: string;
  artists: TasteArtistView[];
  unavailable?: string;
}

/** Best-effort portraits for the names one search returned. */
export interface TasteArtistImagesResponse {
  provider: string;
  images: { name: string; url: string }[];
}

export interface TasteArtistWriteResponse {
  added?: boolean;
  updated?: boolean;
  removed?: boolean;
  artist?: TasteArtistEntry;
  seed_artists: TasteArtistEntry[];
  blocked_artists: TasteArtistEntry[];
}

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

/** One subject the favourites point at, with the items that produced it. */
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
