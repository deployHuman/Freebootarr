/**
 * Shared public vocabulary and internal read shapes for local metadata.
 *
 * The public interfaces are re-exported unchanged by the `local-metadata.ts`
 * barrel; the unbarrelled shapes stay inside this split.
 */

export type LocalMetadataSource = "nfo" | "sidecar" | "filename" | "embedded";

export type LocalArtworkKind =
  | "poster"
  | "backdrop"
  | "banner"
  | "thumb"
  | "season-poster"
  | "logo"
  | "clearart"
  | "discart"
  | "landscape";

export interface LocalArtworkRef {
  kind: LocalArtworkKind;
  path: string;
  source: LocalMetadataSource;
  width?: number;
  height?: number;
}

export interface LocalProviderIds {
  tmdb?: string;
  tvdb?: string;
  imdb?: string;
}

export interface LocalScreenMetadata {
  kind: "movie" | "series" | "episode";
  title: string | null;
  originalTitle: string | null;
  year: number | null;
  overview: string | null;
  runtimeMinutes: number | null;
  genres: string[];
  providerIds: LocalProviderIds;
  season: number | null;
  episode: number | null;
  seriesTitle: string | null;
  aired: string | null;
  nfoPath: string | null;
  artwork: LocalArtworkRef[];
  sources: LocalMetadataSource[];
}

export interface LocalMusicMetadata {
  album: string | null;
  albumArtist: string | null;
  year: number | null;
  artwork: LocalArtworkRef[];
  sources: LocalMetadataSource[];
}

export interface LocalMetadataResult<T> {
  metadata: T;
  warnings: string[];
}

export interface LocalMetadataOptions {
  /** A library root the media path, NFO and every image must stay inside. */
  readonly root?: string;
}

/** The fields an NFO can carry, independent of the media kind that read it. */
export interface LocalNfoFacts {
  title: string | null;
  originalTitle: string | null;
  year: number | null;
  overview: string | null;
  runtimeMinutes: number | null;
  genres: string[];
  providerIds: LocalProviderIds;
  season: number | null;
  episode: number | null;
  seriesTitle: string | null;
  aired: string | null;
}

export interface BoundedTextFailure {
  readonly ok: false;
  readonly reason:
    | "missing"
    | "not-a-regular-file"
    | "over-cap"
    | "grew-past-cap"
    | "unreadable";
  /** The sentence a warning carries; the caller supplies its own prefix. */
  readonly message: string;
  readonly bytes?: number;
  readonly cap?: number;
}

export type BoundedTextResult = { readonly ok: true; readonly text: string } | BoundedTextFailure;

export type ContextResult =
  | { readonly ok: true; readonly context: ReadContext }
  | { readonly ok: false; readonly warnings: string[] };

export interface ReadContext {
  /** The real root when the caller supplied one; null for a bare path. */
  readonly root: string | null;
  readonly warnings: string[];
}

export interface DirectoryEntry {
  readonly name: string;
  readonly lower: string;
}

export interface NfoRead {
  readonly path: string | null;
  readonly facts: LocalNfoFacts;
}

export type Candidate = { readonly ok: true; readonly path: string } | { readonly ok: false; readonly warning: string | null };

export type BoundedRead = { readonly ok: true; readonly text: string } | { readonly ok: false };
