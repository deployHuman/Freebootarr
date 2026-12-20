/**
 * The shapes exchanged by a metadata refresh: its injected ports, its options,
 * the progress it reports and the result it returns.
 */

import type { MediaType } from "../../domain.js";
import type { FanartTvClient } from "../../metadata/fanarttv.js";
import type { ScreenMetadataService } from "../../metadata/screen.js";
import type {
  CatalogMetadataState,
  MetadataCandidateInput,
  SubjectMetadataRecord,
} from "../catalog.js";
import type {
  LocalMetadataResult,
  LocalMusicMetadata,
  LocalScreenMetadata,
} from "../local-metadata.js";
import type { MetadataRefreshSubject } from "../metadata-refresh-facts.js";

export interface MetadataRefreshLocalReaders {
  movie(file: string): Promise<LocalMetadataResult<LocalScreenMetadata>>;
  episode(file: string): Promise<LocalMetadataResult<LocalScreenMetadata>>;
  series(directory: string): Promise<LocalMetadataResult<LocalScreenMetadata>>;
  music(directory: string): Promise<LocalMetadataResult<LocalMusicMetadata>>;
}

export interface MetadataRefreshDeps {
  subjects(limit: number): readonly MetadataRefreshSubject[];
  existing(catalogKey: string): SubjectMetadataRecord | null;
  write(record: SubjectMetadataRecord): void;
  /** Record every provider id the local or online answer proved. */
  addAlias?(input: {
    readonly catalogKey: string;
    readonly provider: string;
    readonly providerId: string;
    readonly kind: string;
  }): void;
  addCandidates(candidates: readonly MetadataCandidateInput[]): number;
  /**
   * The TMDb-backed reader, or a getter for it. The getter is what lets a key
   * pasted after startup take effect: the composition resolves the current
   * provider on every refresh, and `null` still means "no online screen source"
   * rather than an empty answer.
   */
  screen: ScreenMetadataService | null | (() => ScreenMetadataService | null);
  /** Music's online cover source; absent when the process has no adapter. */
  coverArt?: { hasFront(releaseId: string): Promise<boolean> } | null;
  /** Optional Fanart.tv artwork source for banners, clearart, disc art and logos. */
  fanart?: FanartTvClient | null | (() => FanartTvClient | null);
  now(): string;
  local?: MetadataRefreshLocalReaders;
}

export interface MetadataRefreshProgress {
  /** `start` is written before a title is read; `done` after its outcome is known. */
  readonly phase: "start" | "done";
  /** Subjects finished in this call, including the current one for `done`. */
  readonly processed: number;
  /** Subjects this call was given. */
  readonly total: number;
  readonly subject: {
    readonly catalogKey: string;
    readonly mediaType: MediaType;
    readonly name: string;
  };
  /** Present on `done`; skipped titles report `skipped` without a `start`. */
  readonly source?: MetadataRefreshSource | undefined;
  readonly state?: CatalogMetadataState | undefined;
  readonly warnings?: readonly string[] | undefined;
}

export interface MetadataRefreshOptions {
  readonly dryRun: boolean;
  readonly limit: number;
  /** Candidate score at or above which an online match may be accepted. */
  readonly matchFloor: number;
  /** Re-read a title that already has local/online metadata. */
  readonly force?: boolean;
  /** Limit the sweep to one media type. */
  readonly mediaType?: MediaType | undefined;
  /** Limit the sweep to these catalog keys, for a post-import refresh. */
  readonly catalogKeys?: readonly string[] | undefined;
  /** Skip this many matching subjects; a caller loops in bounded batches. */
  readonly offset?: number | undefined;
  /**
   * Allow the online fallbacks. Local sidecar and embedded art are still read
   * when this is false; a recovery import can fill covers without holding a
   * request open for every archive lookup.
   */
  readonly online?: boolean | undefined;
  /**
   * Stops the sweep between subjects.
   *
   * A sweep is serial by construction — the provider is paced at one request
   * every couple of seconds — so a five-hundred-title run is tens of minutes in
   * one request. Without a signal the only way to stop it is to stop the
   * process, and the run row can never say `cancelled` because nothing can
   * cancel it.
   */
  readonly signal?: AbortSignal | undefined;
  /** Called as each subject starts and finishes, for a progress stream. */
  readonly onProgress?: ((progress: MetadataRefreshProgress) => void) | undefined;
  /** Fetch season episode lists for a Plex TV layout; opt-in by the caller. */
  readonly includeEpisodes?: boolean | undefined;
}

export type MetadataRefreshSource =
  | "local"
  | "online"
  | "review"
  | "missing"
  | "skipped"
  | "error";

export interface MetadataRefreshItem {
  readonly catalogKey: string;
  readonly mediaType: MediaType;
  readonly name: string;
  readonly source: MetadataRefreshSource;
  readonly state: CatalogMetadataState;
  readonly warnings: readonly string[];
}

export interface MetadataRefreshReport {
  readonly dryRun: boolean;
  readonly scanned: number;
  readonly written: number;
  readonly local: number;
  readonly online: number;
  readonly review: number;
  readonly missing: number;
  readonly skipped: number;
  readonly errors: number;
  readonly items: readonly MetadataRefreshItem[];
}
