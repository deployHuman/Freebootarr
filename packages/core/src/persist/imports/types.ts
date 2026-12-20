import type {
  ImportPlan,
  ImportRefusal,
  ImportRefusalReport,
  ImportResult,
  PlacementResult,
} from "../../import/types.js";
import type { LibraryRecordInput, LibraryRecording } from "../../library/types.js";

export const IMPORT_STATES = ["placing", "placed", "committed", "failed", "refused"] as const;
export type ImportState = (typeof IMPORT_STATES)[number];

/** The import state names as values, so code never spells a strict state inline. */
export const IMPORT_STATE = {
  placing: "placing",
  placed: "placed",
  committed: "committed",
  failed: "failed",
  refused: "refused",
} as const satisfies Readonly<Record<ImportState, ImportState>>;

export function isImportState(value: unknown): value is ImportState {
  return typeof value === "string" && (IMPORT_STATES as readonly string[]).includes(value);
}

export const IMPORT_FILE_STATES = ["planned", "placed", "refused", "failed"] as const;
export type ImportFileState = (typeof IMPORT_FILE_STATES)[number];

/** The per-file import state names as values. */
export const IMPORT_FILE_STATE = {
  planned: "planned",
  placed: "placed",
  refused: "refused",
  failed: "failed",
} as const satisfies Readonly<Record<ImportFileState, ImportFileState>>;

export function isImportFileState(value: unknown): value is ImportFileState {
  return typeof value === "string" && (IMPORT_FILE_STATES as readonly string[]).includes(value);
}

/**
 * Which entry point wrote the row. A grab import is the scheduled poll's; a
 * manual import is an operator's request and needs no grab, because the
 * request itself is the authority for that placement.
 */
export const IMPORT_SOURCES = ["grab", "manual"] as const;
export type ImportSource = (typeof IMPORT_SOURCES)[number];

/** The import source names as values. */
export const IMPORT_SOURCE = {
  grab: "grab",
  manual: "manual",
} as const satisfies Readonly<Record<ImportSource, ImportSource>>;

export function isImportSource(value: unknown): value is ImportSource {
  return typeof value === "string" && (IMPORT_SOURCES as readonly string[]).includes(value);
}

/**
 * The reasons `recordImport` can report that are not one of the importer's own
 * refusal codes. Kept beside the store because they describe the recording
 * half, not the planner's vocabulary.
 */
export const IMPORT_FAILURE_CODES = [
  "nothing-placed",
  "not-recorded",
  "recording-failed",
  "library-row-missing",
  "import-failed",
] as const;
/**
 * The stable token in front of an import row's free text. A refusal code is the
 * importer's (`target-exists`, `incomplete`, …); the rest are the recording
 * half's, plus `interrupted` for a `placing` row a later tick had to give up on.
 */
export type ImportFailureCode = (typeof IMPORT_FAILURE_CODES)[number] | "interrupted";
export type ImportReasonCode = ImportRefusal | ImportFailureCode;

export interface ImportIntentInput {
  /** Written once; a second `recordIntent` with the same id is refused. */
  readonly id: string;
  /** The grab this import is evidence of; null (or absent) for a manual import. */
  readonly grabId?: string | null;
  /** Defaults from `grabId`: a grab names the row's source, and its absence is a manual act. */
  readonly source?: ImportSource;
  /** The approved decision the library rows will name; absent means none was supplied. */
  readonly decisionId?: number | null;
  /** The library root the import targets; the plan carries its own resolved copy. */
  readonly targetRoot: string;
  readonly plan: ImportPlan;
}

export interface ImportRecord {
  readonly id: string;
  /** Null for a manual import: no grab was involved. */
  readonly grabId: string | null;
  readonly source: ImportSource;
  readonly decisionId: number | null;
  readonly state: ImportState;
  readonly targetRoot: string;
  readonly plan: ImportPlan;
  readonly result: ImportResult | null;
  readonly reason: string | null;
  /** The stable token in front of `reason`, so retry logic reads a code, not prose. */
  readonly reasonCode: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ImportFileRecord {
  readonly importId: string;
  readonly sourcePath: string;
  readonly targetPath: string;
  /** Unknown until the file is placed: a plan has no size of its own. */
  readonly sizeBytes: number | null;
  readonly placedAs: PlacementResult["how"] | null;
  readonly state: ImportFileState;
  readonly error: string | null;
}

export interface ImportStore {
  recordIntent(input: ImportIntentInput): Promise<ImportRecord>;
  markPlaced(id: string, result: ImportResult): Promise<ImportRecord>;
  commit(id: string): Promise<ImportRecord>;
  /** Writes and verifies all library rows in the same transaction as the commit. */
  settlePlaced(id: string, recorder?: LibraryRecorder): Promise<ImportSettlement>;
  /** `code` is stored beside the free text; a failed row without one cannot be acted on. */
  fail(id: string, reason: string, options?: { readonly code?: ImportReasonCode }): Promise<ImportRecord>;
  getImport(id: string): Promise<ImportRecord | null>;
  listImports(): Promise<readonly ImportRecord[]>;
  /**
   * The newest import row for each of these grabs, keyed by grab id.
   *
   * The import poll asks one question — "has this finished grab already been
   * imported?" — and `listImports` answered it by parsing the plan JSON of every
   * import ever recorded. This reads only the rows the poll can act on.
   */
  latestForGrabs(grabIds: readonly string[]): Promise<ReadonlyMap<string, ImportRecord>>;
  getFiles(importId: string): Promise<readonly ImportFileRecord[]>;
}

export interface SqlImportStoreOptions {
  readonly now?: () => number;
}

/** The recorder seam: the default is the library module's own writer. */
export type LibraryRecorder = (input: LibraryRecordInput) => readonly LibraryRecording[];

export interface ImportSettlement {
  readonly record: ImportRecord;
  /** Null when another call already committed the placement. */
  readonly recordings: readonly LibraryRecording[] | null;
}

export interface ImportPlacementOutcome {
  readonly placed: readonly PlacementResult[];
  readonly refused: readonly ImportRefusalReport[];
}

export interface RecordImportInput {
  readonly store: ImportStore;
  /** The row's id, chosen by the caller so it can be logged before placement. */
  readonly importId: string;
  readonly grabId?: string | null;
  readonly source?: ImportSource;
  readonly decisionId?: number | null;
  readonly targetRoot: string;
  readonly plan: ImportPlan;
  /** Manual compatibility only: place files even without a library decision. */
  readonly placeOnly?: boolean;
  /** Runs only after the intent row exists, so bytes can never precede it. */
  readonly place: () => Promise<ImportPlacementOutcome>;
  readonly record?: LibraryRecorder;
}

export interface ImportRecordingOutcome {
  readonly status: "recorded" | "skipped" | "unavailable" | "failed";
  readonly reason: string | null;
  readonly entries: readonly { id: number; path: string; created: boolean }[];
}

export interface ImportFailure {
  /**
   * A token the caller can branch on: one of the importer's refusal codes
   * (`target-exists`, `incomplete`, `hold-exists`, …) or the recording half's
   * own (`library-row-missing`, `not-recorded`, …). The union is referenced,
   * never copied, so a new refusal code needs no change here.
   */
  readonly code: ImportReasonCode;
  readonly reason: string;
}

export interface RecordImportOutcome {
  readonly record: ImportRecord;
  readonly placed: readonly PlacementResult[];
  readonly refused: readonly ImportRefusalReport[];
  readonly recording: ImportRecordingOutcome;
  /** Null only when the row is `committed`; anything else is a failure to report. */
  readonly failure: ImportFailure | null;
}

export type ResumePlacedImportResult =
  | { readonly status: "committed"; readonly record: ImportRecord }
  | { readonly status: "unverified"; readonly reason: string }
  | { readonly status: "skipped" };
