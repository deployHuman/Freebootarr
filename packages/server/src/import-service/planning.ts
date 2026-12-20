import {
  DEFAULT_IMPORT_MODE,
  IMPORT_SOURCE,
  planImport,
  resolveArchiveTool,
  type ArchiveTool,
  type ImportCandidate,
  type ImportPlan,
  type ImportRequest,
  type ImportSource,
  type ImportStore,
  type LibraryRecordInput,
  type LibraryRecording,
  type PlaceOperations,
  type ProviderService,
  type Settings,
} from "@freebootarr/core";
import { withClientPaths } from "./client-paths.js";
import { importLibraryRoot, withSubjectExpectation, withUpgradeIntent } from "./subject.js";
import { unpackPackedRelease } from "./unpack.js";

export interface ImportRunInput {
  readonly request: ImportRequest;
  /** The approved decision that authorises the placement. */
  readonly decisionId?: number;
  /** Explicitly request manual placement without a library row. */
  readonly placeOnly?: boolean;
  /** Optional fingerprint of the exact dry-run plan the caller reviewed. */
  readonly planToken?: string;
  readonly providers?: ProviderService;
  readonly settings?: Settings;
  /** Placement seams; absent runs the engine's real mechanisms. */
  readonly place?: PlaceOperations;
  /** The recorder; defaults to the one that writes the library row. */
  readonly record?: (input: LibraryRecordInput) => readonly LibraryRecording[];
  /** The grab this import is evidence of; absent means a manual import. */
  readonly grabId?: string | null;
  /** Defaults from `grabId`: a grab names the source, and its absence is a manual act. */
  readonly source?: ImportSource;
  /**
   * Resolve target names after the client's path mappings and archive
   * unpacking have made every source a real local file. The import poll names
   * music through embedded tags here; reading them before the mapping read the
   * client's namespace and fell back to the reported name.
   */
  readonly resolveTargets?: (
    files: readonly ImportCandidate[],
    request: ImportRequest,
  ) => Promise<{ readonly targetFor: (relativeName: string) => string }>;
  /** The import store; absent opens the process database. A test injects one. */
  readonly store?: ImportStore;
  /**
   * The external unpacker, resolved per import; absent resolves the configured
   * one (`7zz` on `PATH`). A test injects a fake so the pipeline can be driven
   * without a binary, which is the same shape as `place` above.
   */
  readonly resolveUnpackTool?: () => Promise<ArchiveTool | null>;
}

export interface PlannedRequest {
  readonly plan: ImportPlan;
  /** The temporary extraction this attempt must remove, or null for none. */
  readonly unpackedRoot: string | null;
}

export async function planRequest(input: ImportRunInput): Promise<PlannedRequest> {
  // The replacement intent is built here, once, for both callers. The request
  // body cannot name it; the stored decision and the library row can.
  //
  // Order matters: the subject expectation must be attached before
  // `withUpgradeIntent` can return early, and the client's paths must be
  // resolved before anything reads a source. A mapping refusal never reaches
  // the planner, so its bytes are not even stat'd.
  const { decisionId } = input;
  const withSubject = withSubjectExpectation(input.request, decisionId);
  // Before the client paths: `withClientPaths` reads the request's own roots to
  // decide what a mapping is for, so the media root has to be settled first.
  const configuredRoot = decisionId === undefined ? "" : importLibraryRoot(decisionId, input.settings);
  const withMediaRoot = configuredRoot.length === 0
    ? withSubject
    : { ...withSubject, libraryRoot: configuredRoot };
  const mapped = withClientPaths(withMediaRoot, input.providers, input.source === IMPORT_SOURCE.grab);
  // Unpacking comes after the client paths, because those turn the reported
  // names into files this process can open, and before the upgrade intent,
  // because that reads the target of each candidate and an archive is not one.
  const unpacked = await unpackPackedRelease(
    mapped.request,
    (mapped.request.mode ?? DEFAULT_IMPORT_MODE) !== "apply",
    input.resolveUnpackTool ?? resolveArchiveTool,
  );
  const named = input.resolveTargets === undefined
    ? unpacked.request
    : {
        ...unpacked.request,
        targetPath: (
          await input.resolveTargets(unpacked.request.files, unpacked.request)
        ).targetFor,
      };
  const request = await withUpgradeIntent(named, { decisionId });
  const planned = await planImport(request);
  if (mapped.refusals.length > 0) {
    planned.refusals.unshift(...mapped.refusals);
  }
  planned.refusals.push(...unpacked.refusals);

  return { plan: planned, unpackedRoot: unpacked.root };
}
