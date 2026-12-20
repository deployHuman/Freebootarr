export interface MetadataCacheStats {
  provider: string;
  entries: number;
  bytes: number;
  /** Rows whose TTL passed; kept for a short time as an outage fallback. */
  expired: number;
  oldestFetchedAt: string | null;
  newestFetchedAt: string | null;
}

/**
 * The metadata-provider surface, as `packages/server/src/metadata.ts` shapes it.
 *
 * `providers` holds the ids that are ready to answer. A provider the
 * configuration can name but not build is not dropped: it arrives in
 * `unavailable` with the variable to set, because an absent row reads as "this
 * build has no MusicBrainz support" when the truth is "nobody set a contact
 * address".
 */
export interface MetadataProvidersResponse {
  providers: string[];
  unavailable?: { providerId: string; reason: string }[];
}

/**
 * The kinds `/api/metadata/:provider/search` answers for. The music kinds are
 * MusicBrainz's and the screen kinds are TMDB's; the server refuses a kind the
 * routed provider does not hold, so this union is the wire vocabulary, not a
 * promise that every provider accepts every member.
 */
export type MetadataSubjectKind =
  | "artist"
  | "release-group"
  | "release"
  | "recording"
  | "work"
  | "movie"
  | "series";

export type MetadataDatePrecision = "year" | "month" | "day" | "unknown";

/** A date and how precisely it is known; "1973" is not 1973-01-01. */
export interface MetadataProviderDate {
  value: string;
  precision: MetadataDatePrecision;
}

/** One ranked hit; `score: null` means the provider did not score it, not zero. */
export interface MetadataCandidate {
  provider: string;
  providerId: string;
  kind: MetadataSubjectKind;
  name: string;
  sortName: string | null;
  disambiguation: string | null;
  /** The provider's own scale, 0..100, or null when it did not score the hit. */
  score: number | null;
  /** `score` normalised to 0..1 so providers are comparable without knowing their scale. */
  confidence: number | null;
  artist: string | null;
  date: MetadataProviderDate | null;
  primaryType: string | null;
  secondaryTypes: string[];
  /** The alias the hit matched through, when it did not match on its own name. */
  matchedAlias: string | null;
}

/** The body of `GET /api/metadata/:provider/search`; `title` and `artist` echo the query. */
export interface MetadataSearchResponse {
  provider: string;
  kind: MetadataSubjectKind;
  title?: string;
  artist?: string;
  candidates: MetadataCandidate[];
}

/** Whether a media server also queries MusicBrainz, which shares our rate limit. */
export type MusicBrainzTenantVerdict = "uses" | "does-not-use" | "unknown";

export interface MusicBrainzTenant {
  verdict: MusicBrainzTenantVerdict;
  /** Plugin names that look like a MusicBrainz provider, when the server lists them. */
  plugins: string[];
  /** Libraries whose metadata fetchers name MusicBrainz. */
  libraries: string[];
  /** Why the verdict is `unknown`, in words a person can act on. */
  reason?: string;
}

export interface MusicBrainzTenantResponse {
  tenant: MusicBrainzTenant;
}
