/**
 * Shared shapes for the identification ladder. The ladder itself is in
 * `identify.ts`, the album rungs in `identify-music.ts` and the series rungs in
 * `identify-tv.ts`.
 */

import type { MediaType } from "../domain.js";
import type { AdoptionRating, AdoptionRater } from "./rating.js";
import type { ReleaseLookup } from "./lookup.js";
import type { WalkedFile } from "./walk.js";
import type { MusicFolderFacts, MovieNameFacts, NfoFacts, NfoRefusal } from "./name-facts.js";
import type { TagRefusal } from "./tags.js";
import type {
  ScanAudioFacts,
  ScanConfidence,
  ScanFacts,
  ScanRung,
  ScanSubject,
  ScanTemplateValues,
} from "./scan-types.js";

export interface GroupMatch {
  readonly confidence: ScanConfidence;
  readonly rung: ScanRung | null;
  readonly subject: ScanSubject | null;
  readonly reason: string;
}

export interface FingerprintAlbumResult {
  readonly confidence: ScanConfidence;
  readonly rung: 5 | null;
  readonly subject: ScanSubject | null;
  readonly reason: string;
}

/** The fingerprint seam; a test injects a deterministic album answer. */
export type FingerprintAlbum = (
  files: readonly string[],
  signal?: AbortSignal,
) => Promise<FingerprintAlbumResult>;

export interface ExternalMatch {
  readonly subject: ScanSubject;
  readonly reason: string;
}

/**
 * One local file a bound refused, and why.
 *
 * The readers keep refusing to guess: a cap is a value, not an error, so the
 * scan still identifies the subject from its name and folder. This record is
 * the other half of that rule — a refused file is counted and named instead of
 * disappearing, because a library with a systemic bad sidecar looks exactly
 * like a library with none until someone can see the count.
 */
export type IdentifyRefusal =
  | ({ readonly kind: "nfo" } & NfoRefusal)
  | ({ readonly kind: "tags" } & TagRefusal);

export interface IdentifyOptions {
  readonly root: string;
  readonly mediaType: MediaType;
  readonly rater: AdoptionRater;
  readonly lookup?: ReleaseLookup | undefined;
  readonly fingerprint?: FingerprintAlbum | undefined;
  readonly fingerprintEnabled: boolean;
  /** What another app already matched, keyed by absolute path. */
  readonly external?: ReadonlyMap<string, ExternalMatch> | undefined;
  /** Shared across roots, so a scan cannot spend one budget per directory. */
  readonly lookupBudget: { remaining: number };
  readonly lookupCandidates: number;
  readonly trackDurationToleranceMs: number;
  /** Files read at once; `CONFIG.library.readConcurrency` by default. */
  readonly readConcurrency?: number | undefined;
  /**
   * Called before each file is opened. The scan passes the foreground gate here
   * so a person's request is served between files rather than after all of
   * them; a test passes nothing and reads as fast as the disk allows.
   */
  readonly pause?: (() => Promise<void>) | undefined;
  readonly signal?: AbortSignal | undefined;
  /** Called once per file a byte cap refused; the scan aggregates and logs it. */
  readonly onRefusal?: ((refusal: IdentifyRefusal) => void) | undefined;
}

export interface IdentifiedFile {
  readonly file: WalkedFile;
  readonly facts: ScanFacts;
  readonly confidence: ScanConfidence;
  readonly rung: ScanRung | null;
  readonly subject: ScanSubject | null;
  readonly action: "adopt" | "none";
  readonly reason: string;
}

export interface FileFacts {
  readonly file: WalkedFile;
  readonly tags: Readonly<Record<string, string>>;
  readonly audio: ScanAudioFacts | null;
  readonly folder: MusicFolderFacts | null;
  readonly movie: MovieNameFacts | null;
  readonly nfo: NfoFacts | null;
  readonly rating: AdoptionRating;
  readonly template: ScanTemplateValues;
}
