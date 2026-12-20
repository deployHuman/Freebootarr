/**
 * Importing an existing library: the scan's vocabulary.
 *
 * A scan is a record, not a promise. It says "at this moment, this file looked
 * like this, and this is why I believe it is that release". The identity is the
 * file's, not the subject's, because the same bytes at the same path must stay
 * one row across rescans; the matched subject is the best answer the ladder
 * could produce, and its confidence says how many signals agreed.
 *
 * Nothing in these types names a provider id as *our* identity. A MusicBrainz
 * release id or a TMDB id is an alias of the adopted subject, exactly as it is
 * on a decision, so a provider merge can retire an id without erasing the row.
 */

import type { DecisionQuality } from "../decisions.js";
import type { MediaType } from "../domain.js";

export const SCAN_STATES = ["running", "done", "failed", "cancelled"] as const;
export type ScanState = (typeof SCAN_STATES)[number];
export const SCAN_STATE = {
  running: "running",
  done: "done",
  failed: "failed",
  cancelled: "cancelled",
} as const satisfies Readonly<Record<ScanState, ScanState>>;

/**
 * The network scan's vocabulary, reused: two independent signals are
 * `confirmed`, one is `possible`, and nothing is `unmatched`. Possible is
 * adoptable only when a person ticks it; organise requires confirmed.
 */
export const SCAN_CONFIDENCES = ["confirmed", "possible", "unmatched"] as const;
export type ScanConfidence = (typeof SCAN_CONFIDENCES)[number];

/**
 * The identification ladder. Rung 1 is a provider id in the file's own tags,
 * 2 the release parser, 3 the folder shape, 4 a MusicBrainz track-count and
 * duration match, and 5 an opt-in Chromaprint fingerprint.
 */
export const SCAN_RUNGS = [1, 2, 3, 4, 5] as const;
export type ScanRung = (typeof SCAN_RUNGS)[number];

/**
 * What the preview proposes. `adopt` is the only action Stage A offers, and it
 * writes rows rather than files; `none` is the honest answer for an unmatched
 * file, which is listed with its reason rather than hidden.
 */
export const SCAN_ACTIONS = ["adopt", "none"] as const;
export type ScanAction = (typeof SCAN_ACTIONS)[number];

export interface ScanRoot {
  /** The configured root, as the operator wrote it. */
  readonly path: string;
  readonly mediaType: MediaType;
  /** The resolved root, or null when it could not be read. */
  readonly realPath: string | null;
  /** Why the root could not be walked; null when it was. */
  readonly error: string | null;
}

export interface ScanCounts {
  readonly total: number;
  readonly byConfidence: Readonly<Record<ScanConfidence, number>>;
  readonly byAction: Readonly<Record<ScanAction, number>>;
  readonly byMediaType: Readonly<Record<MediaType, number>>;
}

export interface LibraryScan {
  readonly id: string;
  readonly state: ScanState;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly roots: readonly ScanRoot[];
  readonly mediaTypes: readonly MediaType[];
  /** The effective fingerprint switch, so a preview says what ran. */
  readonly fingerprint: boolean;
  /** Things the scan could not do, named; an absent rung is never silent. */
  readonly warnings: readonly string[];
  readonly counts: ScanCounts;
  /** Why the scan stopped early or failed; null for a completed run. */
  readonly reason: string | null;
}

/**
 * File identity, not content identity: dev/ino/mtime/size is the evidence a
 * rescan and a later organise can compare without reading a byte. An optional
 * hash exists for callers that need one; the scan does not compute it by
 * default, because hashing a 200k-file library is a second pass nobody asked
 * for.
 */
export interface ScanFileIdentity {
  readonly dev: number;
  readonly ino: number;
  readonly mtimeMs: number;
  readonly sizeBytes: number;
}

export interface ScanSubject {
  /** The subject kind the record uses: `release`, `movie`, `episode`, `folder`… */
  readonly kind: string;
  readonly id: string;
  readonly name: string;
}

/** What an audio file's own bytes said, when they could be read. */
export interface ScanAudioFacts {
  readonly lossless: boolean;
  readonly bitrateKbps: number | null;
  readonly bitDepth: number | null;
  readonly sampleRate: number | null;
  readonly durationMs: number | null;
  readonly trackNumber: number | null;
  readonly discNumber: number | null;
  readonly discCount: number | null;
  /** How many audio files share this album folder; a rung-4 comparison. */
  readonly trackCount: number | null;
}

/**
 * The values a naming template may use. Every value is read from the file or
 * its match, never invented: an absent year stays absent and the renderer
 * refuses rather than writing "undefined" into a path.
 */
export interface ScanTemplateValues {
  readonly albumartist?: string;
  readonly release?: string;
  readonly disc?: number;
  readonly track?: number;
  readonly title?: string;
  readonly year?: number;
  readonly quality?: string;
  readonly ext?: string;
  readonly series?: string;
  readonly season?: number;
  readonly episode?: number;
  readonly absolute?: number;
  readonly compilation?: boolean;
  readonly multiDisc?: boolean;
}

/**
 * The durable part of an item's identity: everything adopt and organise need
 * to write a row or render a path without re-reading tags.
 */
export interface ScanFacts {
  /** The tag fields that were read, with provider ids kept as their own keys. */
  readonly tags: Readonly<Record<string, string>>;
  readonly audio: ScanAudioFacts | null;
  /** The rater's verdict for this file; null when it could not be rated. */
  readonly quality: DecisionQuality | null;
  readonly components: Readonly<Record<string, number>> | null;
  readonly revision: { readonly version: number; readonly proper: boolean } | null;
  readonly template: ScanTemplateValues;
}

export interface LibraryScanItem {
  readonly id: number;
  readonly scanId: string;
  readonly path: string;
  readonly mediaType: MediaType;
  readonly sizeBytes: number;
  readonly identity: ScanFileIdentity;
  readonly rung: ScanRung | null;
  readonly confidence: ScanConfidence;
  readonly subject: ScanSubject | null;
  readonly action: ScanAction;
  readonly reason: string;
  readonly facts: ScanFacts;
}

export interface ScanRootInput {
  readonly path: string;
  readonly mediaType: MediaType;
}

/** What a caller asks for; every field is optional and resolved from settings. */
export interface LibraryScanRequest {
  /** Defaults to every enabled media type. */
  readonly mediaTypes?: readonly MediaType[];
  /** Defaults to each type's configured `library_root`. */
  readonly roots?: readonly ScanRootInput[];
  /**
   * One run's answer to the fingerprint question. Absent uses the
   * `library.fingerprint` setting; true may turn it on for this run, and false
   * turns it off for this run even when the setting is on.
   */
  readonly fingerprint?: boolean;
  /**
   * Add every matched file to the library when the walk finishes.
   *
   * The scan still writes a preview first, so a stopped or failed walk imports
   * nothing. A caller that wants the preview alone omits this; the UI sends it
   * because "show me what is already on disk" should not need a second click.
   */
  readonly autoImport?: boolean;
}

export interface LibraryScanPage {
  readonly scan: LibraryScan;
  readonly items: readonly LibraryScanItem[];
  readonly page: { readonly limit: number; readonly offset: number; readonly returned: number };
}

export interface LibraryScanList {
  readonly scans: readonly LibraryScan[];
  /** `total` is every run on record, so a pager can say how many are older. */
  readonly page: {
    readonly limit: number;
    readonly offset: number;
    readonly returned: number;
    readonly total: number;
  };
}

export interface LibraryScanQuery {
  readonly confidence?: ScanConfidence | undefined;
  readonly action?: ScanAction | undefined;
  readonly mediaType?: MediaType | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

/** The fingerprint seam: a test supplies a deterministic answer. */
export interface FingerprintResult {
  readonly durationSeconds: number;
  readonly fingerprint: string;
}

export interface AcoustIdMatch {
  readonly score: number;
  readonly recordingId: string;
  readonly title: string | null;
  readonly artist: string | null;
  readonly releaseGroupId: string | null;
  readonly releaseGroupTitle: string | null;
}
