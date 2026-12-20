/**
 * The import contract: plan → place → commit.
 *
 * The commit point is the caller's database transaction, not the file copy: a
 * placed file is not imported until a row says so, and a crash between the two
 * leaves a download that can be planned again. That is why this module only
 * describes placement and never records it.
 *
 * A replacement is a plan, not a refusal: when a target already holds a
 * different file and the caller supplies an upgrade intent, `planImport` asks
 * `decideUpgrade` whether the candidate is strictly better and, only then,
 * emits a staged placement, a hold and a final rename. A hold is a rename to a
 * derived path — this module has no delete step and no copy-then-delete
 * fallback, so a stop after any step leaves one complete copy on disk.
 *
 * Deliberately absent from this pass: unpacking archives, the database row,
 * and deleting a source after a move — the downloader owns its files and
 * removes the job itself.
 */

import type { CandidateAssessment } from "../decide/types.js";
import type { ExistingFile, UpgradeOptions } from "../decide/upgrade.js";

/** A dry run describes what would happen; only `apply` writes. */
export type ImportMode = "dry-run" | "apply";

/**
 * What a replacement needs to be decided: the candidate's assessment (as the
 * decision engine rated it) and the library's record of the copy in place.
 */
export interface UpgradeIntent {
  readonly candidate: CandidateAssessment;
  readonly existing: ExistingFile;
}

export interface ImportCandidate {
  /** Absolute, inside the download root. */
  readonly sourcePath: string;
  /** Untrusted, as reported by the client. */
  readonly relativeName: string;
  /**
   * The client's reported relative name when a path mapping rewrote
   * `relativeName` to be relative to the download root. Naming templates and a
   * fallback name use it so a mapped mount does not add its local prefix to a
   * placed path; absent when `relativeName` is still the reported name.
   */
  readonly reportedRelativeName?: string;
  /**
   * The size the client claims. Informational: the size on disk is
   * authoritative, and a short local file means "still downloading, retry" —
   * a scheduling fact, not a refusal.
   */
  readonly sizeBytes: number;
  /**
   * When this file would replace a different file already at its target: the
   * candidate's assessment and the library's record of the copy in place.
   * Absent means no gain can be proven, so an occupied target stays a refusal.
   */
  readonly replaces?: UpgradeIntent;
}

/**
 * The release an approving decision names, in the facts a file name can be
 * compared against: which subject, which year, which episode coordinates and
 * how large the set is.
 *
 * It is built for a single-file subject (a movie, a movie-shaped TV decision or
 * one TV episode) and never for an album: an album's name is not a track's
 * name, and comparing them would refuse every real album.
 */
export interface ImportSubjectExpectation {
  readonly title: string;
  readonly year?: number;
  /** Expected TV season; absent for a film or a decision without coordinates. */
  readonly season?: number;
  /** Expected TV episodes; empty means a whole-season marker (season only). */
  readonly episodes?: readonly number[];
  /** True for a whole-season subject; the release's stated size covers many files. */
  readonly seasonPack?: boolean;
  /** Expected absolute episode number, when the subject uses absolute numbering. */
  readonly absolute?: number;
  /** The size the approving decision's release stated, when it stated one. */
  readonly sizeBytes?: number;
}

export interface ImportRequest {
  /** Absolute. */
  readonly downloadRoot: string;
  /** Absolute. */
  readonly libraryRoot: string;
  readonly files: readonly ImportCandidate[];
  /** Relative to `libraryRoot`. */
  readonly targetPath: (relativeName: string) => string;
  /** Default `dry-run`. */
  readonly mode?: ImportMode;
  /** Default false. */
  readonly allowMove?: boolean;
  /**
   * The operator's explicit "I meant to change this much". Without it, a plan
   * past `import.bulkTargetLimit` targets or `import.bulkShareRatio` of a
   * destination directory is refused wholesale and moves nothing.
   */
  readonly allowBulk?: boolean;
  /** Default false. */
  readonly allowSymlinkSource?: boolean;
  /** Absolute paths that are never written or replaced, with their subtrees. */
  readonly protectPaths?: readonly string[];
  /**
   * The profile's upgrade rules. A candidate's `replaces` intent is evaluated
   * only when these are present; without rules nothing is replaced.
   */
  readonly upgrade?: UpgradeOptions;
  /**
   * The subject the approving decision named, when the caller resolved one.
   * Its presence is the evidence a name is compared against; its absence is
   * silence, never a wildcard.
   */
  readonly subject?: ImportSubjectExpectation;
  /**
   * The download client whose path namespace the candidates were reported in.
   * Read by the server's import service, never by this planner: the service
   * resolves `sourcePath` through the provider's mappings before planning, so
   * by the time a request arrives here every path is local.
   */
  readonly clientId?: string;
}

/**
 * `hold` renames the copy in place to its derived hold path, `finalize`
 * renames a staged file onto the target name. Neither deletes anything.
 */
export type StepKind =
  | "validate"
  | "link"
  | "copy"
  | "move"
  | "sidecar"
  | "hold"
  | "finalize"
  | "refuse";

export interface PlanStep {
  kind: StepKind;
  /** The path bytes are read from; a followed symlink is recorded resolved. */
  from: string;
  to: string;
  /** Why this mechanism was chosen, in words a log line or UI can show. */
  because: string;
  /** Filesystem evidence carried across plan, placement and restart. */
  readonly expectedSource?: FileIdentity;
}

export interface FileIdentity {
  readonly dev: number;
  readonly ino: number;
  readonly size: number;
  readonly mtimeMs: number;
}

export interface ImportRefusalReport {
  /** The candidate the refusal is about (its source path); `message` names the target. */
  readonly path: string;
  readonly code: ImportRefusal;
  readonly message: string;
}

export interface ImportPlan {
  steps: PlanStep[];
  refusals: ImportRefusalReport[];
  /**
   * How much of the library this plan would change, and whether that tripped a
   * bound. Present on every plan, refused or not, so a caller can show the
   * counts before an apply instead of after it.
   */
  bulk?: {
    readonly targets: number;
    readonly targetLimit: number;
    readonly largestShare: number;
    readonly shareLimit: number;
    readonly largestShareDirectory: string | null;
    readonly overLimit: boolean;
    readonly overShare: boolean;
    readonly refused: boolean;
    readonly overridden: boolean;
  };
  /**
   * Resolved roots, carried so place() can re-check containment. Plan and place
   * are separate phases, and the download tree is writable by the client in
   * between; without this, a swapped symlink redirects the import.
   */
  roots: { downloadRoot: string; libraryRoot: string };
}

export type ImportRefusal =
  | "outside-download-root"
  | "outside-library-root"
  | "traversal"
  | "absolute-name"
  | "symlink-not-allowed"
  | "not-a-regular-file"
  | "extension-not-allowed"
  | "target-exists"
  | "target-is-directory"
  | "protected"
  /** The library root is not writable, so nothing can be placed or moved there. */
  | "library-read-only"
  | "no-space"
  | "case-collision"
  /** The local file is shorter than the client reported, so it is still arriving. */
  | "incomplete"
  /** The derived hold path is already occupied by an earlier copy; nothing is overwritten. */
  | "hold-exists"
  /** A holding rename cannot be guaranteed on one filesystem, and there is no copy-then-delete fallback. */
  | "cross-device-hold"
  /** A staged replacement already exists beside the target and is not this candidate. */
  | "replacement-conflict"
  /** The name says sample or trailer, or the size beside its siblings does. */
  | "sample-file"
  /** A stated disc/part ordinal has no sibling, or the file is short of the stated set size. */
  | "set-incomplete"
  /** The parsed name is a different release than the subject the decision approved. */
  | "subject-mismatch"
  /** The download client's path could not be mapped into the importer's namespace. */
  | "unmapped-client-path"
  /** One path component (see `isSafePathSegment`) is empty. */
  | "segment-empty"
  /** One path component contains a path separator. */
  | "segment-separator"
  /** One path component contains a control character. */
  | "segment-control"
  /** One path component contains a character a target filesystem forbids. */
  | "segment-forbidden"
  /** One path component ends with a dot or a space, which Windows strips. */
  | "segment-trailing"
  /** One path component is a Windows device name. */
  | "segment-reserved"
  /** One path component is longer than 255 UTF-8 bytes. */
  | "segment-too-long"
  /** The plan would change more of a library than the bulk bounds allow; nothing was planned. */
  | "bulk-guard"
  /**
   * The download holds no media file at all, only archives that would have to
   * be unpacked first. Named separately from `extension-not-allowed` so an
   * operator sees "this is a packed release", not "this file was rejected".
   */
  | "archive-required"
  /** The archive is encrypted, or its format has no reader in this process. */
  | "archive-unsupported"
  /** The archive's structure does not parse or a CRC disagrees; it is not a syncing file. */
  | "archive-damaged"
  /** An entry count, uncompressed total, per-entry size or ratio is past the configured cap. */
  | "archive-cap"
  /** An entry is absolute, contains a parent segment, is a link, or would land outside the extraction root. */
  | "archive-entry-unsafe"
  /** A multi-part set is missing a part or a part's size disagrees: it is still arriving. */
  | "archive-partial"
  /**
   * Placement finished but the placed set does not conserve the plan: a planned
   * target has no file of the planned size, or a file exists that the plan did
   * not ask for. Checked before the commit, so a short write never becomes a row.
   */
  | "conservation-mismatch"
  /** The external unpacker ran past the configured bound and was stopped. */
  | "archive-timeout";

export interface PlacementResult {
  path: string;
  /** The mechanism that actually ran, so a fallback is visible, never implied. */
  how: "link" | "copy" | "move";
  bytes: number;
  /**
   * True when the target already held this exact content — the same inode, or
   * the same size with every byte equal — so nothing was written and `how`
   * describes the copy that was already there. A re-import of an unchanged
   * file therefore reports `adopted: true` rather than a second placement.
   *
   * `place()` always sets it; it is optional in the type only so a fixture
   * built by hand (a test, a persisted view) need not restate a `false`.
   */
  adopted?: boolean;
}

export interface ImportResult {
  planned: ImportPlan;
  placed: PlacementResult[];
  refused: ImportRefusalReport[];
  dryRun: boolean;
}
