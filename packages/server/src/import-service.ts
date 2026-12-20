/**
 * One composition of the import sequence: intent → plan → place → record → commit.
 *
 * The HTTP route and the scheduled `import-poll` both perform the same steps,
 * and the recording rules are the part that must not drift. So both call
 * `runImport` and neither writes an import row itself: `recordImport` in the
 * core store is the one recording path, and it carries the same facts —
 * plan, placements, decision link, source, timestamps — for a manual request
 * and for a polled grab.
 *
 * `planImport` runs once in both modes: a dry run and an apply see the same
 * steps for the same filesystem state, and a dry run writes nothing at all.
 * Only an apply records an intent, places, records the library rows and
 * commits — and only an apply can fail. A failure is returned, never hidden in
 * a JSON field: the route reports it as a non-2xx, because "the command
 * succeeded and the file was not recorded" is the bug this module exists to
 * stop repeating (Sonarr/Sonarr#9385, #8900, #8647).
 *
 * Two request-wide facts are added here, before the planner sees anything,
 * because both come from the stored decision and the provider registry rather
 * than from the request body:
 *
 * - **The subject the decision approved**, as `ImportSubjectExpectation`, so
 *   the planner can refuse a file that is a different release. It is built for
 *   a single-file subject only — a movie, or a movie-shaped TV decision. An
 *   album's name is not a track's name, so a music decision never produces
 *   one: comparing the two would refuse every real album.
 * - **The client's path namespace**, through the provider's `pathMappings`,
 *   so a container that cannot see the client's path still reads the right
 *   file. A candidate that cannot be mapped becomes a refusal here and never
 *   reaches the planner; with no `clientId` the request is untouched.
 */

import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  DEFAULT_IMPORT_MODE,
  ProviderService,
  SqlImportStore,
  editionOutranksBitrate,
  effectiveSettings,
  extractUnpacked,
  freeBytesAt,
  getDecision,
  isPlannableFile,
  libraryRootFor,
  mediaQualityCutoffRank,
  mediaQualityUpgradesAllowed,
  getLibraryEntryByPath,
  libraryEntryAsExistingFile,
  isWithinRoot,
  loggerFor,
  parseTvSubjectId,
  tvSeriesTitleFromSubjectName,
  packedRelease,
  placeImport,
  planImport,
  planUnpack,
  realPathOfNearest,
  resolveArchiveTool,
  recordImport,
  requireApprovedImportDecision,
  resolveClientPath,
  unpackLimitsFromConfig,
  unpackSpaceMarginBytes,
  unpackSpaceRefusal,
  type ArchiveTool,
  type CandidateAssessment,
  type Decision,
  type ImportCandidate,
  type ImportFailure,
  type ImportPlan,
  type ImportRefusalReport,
  type ImportRequest,
  type ImportSource,
  type ImportState,
  type ImportStore,
  type ImportSubjectExpectation,
  type LibraryRecordInput,
  type LibraryRecording,
  type PlaceOperations,
  type Settings,
  type PlacementResult,
  type UpgradeIntent,
} from "@freebootarr/core";

/**
 * The candidate the approving decision judged, rebuilt for `decideUpgrade`.
 *
 * Only the dimensions the comparison reads are rebuilt: rank, revision and
 * components. The decision does not store a protocol, and the comparison does
 * not read one, so the release carries the torrent default rather than a fact
 * the row cannot prove. A decision with no release cannot name what would
 * replace the file; that case builds nothing and the target stays a refusal.
 */
function candidateFromDecision(decision: Decision): CandidateAssessment | null {
  const release = decision.release;
  if (release === null) return null;
  const quality = decision.quality;
  return {
    candidateId: release.identity ?? `decision-${decision.id}`,
    release: {
      indexerId: release.indexerId,
      protocol: "torrent",
      sizeBytes: release.sizeBytes,
      revision: null,
    },
    rating:
      quality === null
        ? { raterId: "unrated", raterVersion: 0, rank: -1, label: "unrated", components: {} }
        : {
            raterId: quality.raterId,
            raterVersion: quality.raterVersion,
            rank: quality.rank,
            label: quality.label,
            components: decision.components ?? {},
          },
    validation: { outcome: "approved", gate: null, reasons: [] },
  };
}

/**
 * The subject one decision approved, in the terms a file name is compared
 * against — or null when the decision is about more than one file.
 *
 * A movie decision names the film. A TV decision names an episode, not the
 * file, so it produces nothing; the one exception is a movie-shaped TV
 * decision (`subjectKind: "movie"`), which is still one file. Music never
 * produces an expectation here: an album's name is not a track's name, and a
 * comparison between them would refuse every real album.
 */
export function subjectExpectationOf(decision: Decision): ImportSubjectExpectation | null {
  const singleFile =
    decision.mediaType === "movie" ||
    (decision.mediaType === "tv" && decision.subjectKind === "movie") ||
    (decision.mediaType === "tv" && decision.subjectKind === "episode");
  if (!singleFile) return null;

  const stated = decision.subjectName.trim();
  if (stated.length === 0) return null;
  const withYear = /^(.*?)\s*\((\d{4})\)\s*$/.exec(stated);
  const title = (withYear === null ? stated : withYear[1] ?? "").trim();
  if (title.length === 0) return null;
  const year = withYear === null ? undefined : Number(withYear[2]);

  const tv = decision.mediaType === "tv" ? parseTvSubjectId(decision.subjectId) : null;
  // A series title is what an episode comparison needs; `tvIdentify` appends
  // the coordinates to the name ("Show S01E02"), so the shared helper strips
  // that suffix while keeping the full string as the fallback.
  const episodeTitle = tv === null ? title : tvSeriesTitleFromSubjectName(title) || title;

  const sizeBytes = decision.release?.sizeBytes ?? undefined;
  return {
    title: episodeTitle,
    ...(year === undefined ? {} : { year }),
    ...(tv?.seasonNumber !== null && tv?.seasonNumber !== undefined
      ? { season: tv.seasonNumber }
      : {}),
    ...(tv !== null && tv.seasonNumber !== null
      ? { episodes: [...tv.episodes] }
      : {}),
    ...(tv?.seasonPack === true ? { seasonPack: true } : {}),
    ...(tv?.absolute !== null && tv?.absolute !== undefined
      ? { absolute: tv.absolute }
      : {}),
    ...(sizeBytes === undefined || sizeBytes === null || sizeBytes <= 0 ? {} : { sizeBytes }),
  };
}

/**
 * Attach the deciding subject, before `withUpgradeIntent` can return early.
 *
 * A caller that names a decision is telling the importer what it approved; the
 * expectation is evidence for the planner, and its absence is silence.
 */
/**
 * The root this placement belongs in: the media type's own when it has one, the
 * shared `import.library_root` otherwise.
 *
 * This is the seam "whose library?" needed. A person with music, films and TV in
 * three trees cannot express that with one leaf, and the decision is the only place
 * that knows which type this placement is for. Read once here, so the planner stays
 * a function of its request and never reads a setting.
 *
 * A request that already names a *different* root keeps it: the caller said so, and
 * a per-media default is a default, not an override.
 */
export function importLibraryRoot(decisionId: number | undefined, settings = effectiveSettings()): string {
  const decision = decisionId === undefined ? null : getDecision(decisionId);
  return decision === null ? settings.import.library_root.trim() : libraryRootFor(decision.mediaType, settings);
}

function withSubjectExpectation(
  request: ImportRequest,
  decisionId: number | undefined,
): ImportRequest {
  if (decisionId === undefined) return request;
  if (request.subject !== undefined) return request;
  const decision = getDecision(decisionId);
  if (decision === null) return request;
  const subject = subjectExpectationOf(decision);
  return subject === null ? request : { ...request, subject };
}

let processProviders: ProviderService | null = null;

/**
 * The process-wide registry, memoised the way acquisition memoises it: the
 * database underneath is the core's singleton, so this is one writer reached
 * through one object, not a second one.
 */
function providerService(): ProviderService {
  processProviders ??= new ProviderService();
  return processProviders;
}

interface ClientPathOutcome {
  readonly request: ImportRequest;
  readonly refusals: readonly ImportRefusalReport[];
}

function mappingRefusal(candidate: ImportCandidate, message: string): ImportRefusalReport {
  return { path: candidate.sourcePath, code: "unmapped-client-path", message };
}

/**
 * Resolve every candidate's source through the named client's namespace.
 *
 * The planner compares the source to its download-relative name. Give it
 * both in the local namespace, while deriving the destination from the
 * original reported name. Mapping a mount must not rename library files.
 *
 * A candidate that cannot be mapped is a refusal with `unmapped-client-path`
 * and is removed from the request, so it never reaches the planner and its
 * bytes are never touched. With no `clientId` nothing changes at all.
 */
function withClientPaths(
  request: ImportRequest,
  service: ProviderService | undefined,
  allowAlreadyLocal: boolean,
): ClientPathOutcome {
  const clientId = request.clientId;
  if (clientId === undefined) return { request, refusals: [] };

  let mappings: readonly string[];
  try {
    const provider = (service ?? providerService()).get(clientId);
    if (provider === null && !allowAlreadyLocal) {
      const message = `download client "${clientId}" does not exist, so its paths cannot be mapped`;
      return {
        request: { ...request, files: [] },
        refusals: request.files.map((file) => mappingRefusal(file, message)),
      };
    }
    if (provider !== null && provider.kind !== "download-client") {
      const message = `provider "${clientId}" is an ${provider.kind}, not a download client`;
      return {
        request: { ...request, files: [] },
        refusals: request.files.map((file) => mappingRefusal(file, message)),
      };
    }
    const configured = provider?.settings.pathMappings;
    mappings = Array.isArray(configured)
      ? configured.filter((entry): entry is string => typeof entry === "string")
      : [];
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const message = `the path mappings of "${clientId}" could not be read: ${detail}`;
    return {
      request: { ...request, files: [] },
      refusals: request.files.map((file) => mappingRefusal(file, message)),
    };
  }

  const files: ImportCandidate[] = [];
  const targets = new Map<string, string>();
  const refusals: ImportRefusalReport[] = [];
  for (const file of request.files) {
    const alreadyLocal = allowAlreadyLocal && mappings.length === 0 && path.isAbsolute(file.sourcePath) &&
      isWithinRoot(request.downloadRoot, file.sourcePath);
    const resolved = alreadyLocal
      ? { ok: true as const, path: file.sourcePath }
      : resolveClientPath(mappings, file.sourcePath);
    if (!resolved.ok) {
      refusals.push(
        mappingRefusal(
          file,
          `"${file.relativeName}" was reported at "${file.sourcePath}", and ${resolved.detail} ` +
            `(${resolved.reason}); add a "<client path>=<local path>" mapping for "${clientId}"`,
        ),
      );
      continue;
    }
    const relativeName = path.relative(request.downloadRoot, resolved.path);
    if (targets.has(relativeName)) {
      refusals.push(mappingRefusal(file, "another reported file resolves to the same local source"));
      continue;
    }
    targets.set(relativeName, request.targetPath(file.relativeName));
    files.push({
      ...file,
      relativeName,
      sourcePath: resolved.path,
      reportedRelativeName: file.reportedRelativeName ?? file.relativeName,
    });
  }
  return {
    request: { ...request, files, targetPath: (name) => targets.get(name) ?? request.targetPath(name) },
    refusals,
  };
}

export interface UpgradeIntentOptions {
  /** The decision that must authorise every replacement; absent builds none. */
  readonly decisionId?: number | null | undefined;
  /** The operator switch; defaults to `effectiveSettings().import.allow_upgrades`. */
  readonly allowUpgrades?: boolean;
  /** Effective scoring weights; defaults to `effectiveSettings().weights`. */
  readonly weights?: Readonly<Record<string, number>>;
}

/**
 * The one builder for a replacement intent.
 *
 * Both entry points — the manual `POST /api/import` and the scheduled
 * `import-poll` — reach this through `runImport`, so a grab and a hand-placed
 * file cannot disagree about what "a better release" means. Nothing in the
 * request body names `replaces` or `upgrade`: the route parses a fixed set of
 * fields, and the intent is derived here from the stored decision and the
 * library row at the resolved target.
 *
 * With `import.allow_upgrades` or the media type's `quality.upgrade_allowed`
 * off, or no approved decision, or no library row at the target, the request is
 * returned untouched and the planner keeps refusing `target-exists` exactly as
 * before. The weights are the effective settings, never a second copy of the
 * numbers.
 */
export async function withUpgradeIntent(
  request: ImportRequest,
  options: UpgradeIntentOptions = {},
): Promise<ImportRequest> {
  if (options.decisionId === undefined || options.decisionId === null) return request;

  const settings = effectiveSettings();
  if (!(options.allowUpgrades ?? settings.import.allow_upgrades)) return request;

  const decision = getDecision(options.decisionId);
  if (decision === null || decision.outcome !== "approved") return request;
  if (!mediaQualityUpgradesAllowed(decision.mediaType, settings)) return request;
  const candidate = candidateFromDecision(decision);
  if (candidate === null) return request;

  const libraryRoot = path.resolve(request.libraryRoot);
  const files: ImportCandidate[] = [];
  let replacements = 0;
  for (const file of request.files) {
    const targetName = request.targetPath(file.relativeName);
    const logical = path.resolve(libraryRoot, targetName);
    if (!isWithinRoot(libraryRoot, logical)) {
      files.push(file);
      continue;
    }
    const target = path.join(
      await realPathOfNearest(path.dirname(logical)),
      path.basename(logical),
    );
    const entry = getLibraryEntryByPath(target);
    if (entry === null) {
      files.push(file);
      continue;
    }
    const intent: UpgradeIntent = { candidate, existing: libraryEntryAsExistingFile(entry) };
    files.push({ ...file, replaces: intent });
    replacements += 1;
  }

  if (replacements === 0) return request;
  return {
    ...request,
    files,
    upgrade: {
      upgradesAllowed: true,
      weights: options.weights ?? settings.weights,
      // The operator's per-media answers to "which upgrades count". Read here,
      // at the one place the intent is built, so the planner never reads
      // settings and the comparator never guesses.
      editionOutranksBitrate: editionOutranksBitrate(decision.mediaType),
      qualityCutoffRank: mediaQualityCutoffRank(decision.mediaType, settings),
    },
  };
}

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

export type ImportRecordingStatus = "recorded" | "skipped" | "unavailable" | "failed";

export class ImportPlanChangedError extends Error {
  constructor() {
    super("The import plan changed. Preview it again before placing files.");
    this.name = "ImportPlanChangedError";
  }
}

export function importPlanToken(plan: ImportPlan, decisionId: number | undefined): string {
  // Include the internal filesystem identity proofs, not just the visible steps.
  return createHash("sha256").update(JSON.stringify({ decisionId, plan })).digest("hex");
}

export interface ImportRecordingView {
  readonly status: ImportRecordingStatus;
  /** Why nothing was recorded, or what the recorder said when it failed. */
  readonly reason?: string;
  readonly entries?: readonly { id: number; path: string; created: boolean }[];
}

export interface ImportRunResult {
  readonly planned: ImportPlan;
  readonly placed: readonly PlacementResult[];
  readonly refused: readonly ImportRefusalReport[];
  readonly dryRun: boolean;
  readonly recording: ImportRecordingView;
  /** The import row id; null for a dry run, which records nothing. */
  readonly importId: string | null;
  /** The row's state after the attempt; null for a dry run. */
  readonly importState: ImportState | null;
  /** Null only for a dry run or a committed apply; a caller must report the rest. */
  readonly failure: ImportFailure | null;
}

/**
 * Plan, place when the mode says so, record the placement and commit it.
 *
 * The caller may keep the plan: `planned` is returned in both modes, and the
 * order is fixed so a caller that persists between the phases can still use
 * `planImport`/`placeImport` directly with the same result shapes.
 */
export async function runImport(input: ImportRunInput): Promise<ImportRunResult> {
  const apply = (input.request.mode ?? DEFAULT_IMPORT_MODE) === "apply";
  const decisionId = input.decisionId;
  const placeOnly = input.placeOnly === true && input.source !== "grab" &&
    (input.grabId === undefined || input.grabId === null);
  if (apply && decisionId !== undefined) requireApprovedImportDecision(decisionId);
  const planning: PlannedRequest =
    apply && decisionId === undefined && !placeOnly
      ? {
          plan: {
            steps: [],
            refusals: [],
            roots: {
              downloadRoot: input.request.downloadRoot,
              libraryRoot: input.request.libraryRoot,
            },
          },
          unpackedRoot: null,
        }
      : await planRequest(input);
  const planned = planning.plan;

  if (!apply) {
    return {
      planned,
      placed: [],
      refused: [...planned.refusals],
      dryRun: true,
      recording: {
        status: "skipped",
        reason: "a dry run places nothing, so there is nothing to record",
      },
      importId: null,
      importState: null,
      failure: null,
    };
  }

  try {
    if (input.planToken !== undefined && input.planToken !== importPlanToken(planned, decisionId)) {
      throw new ImportPlanChangedError();
    }

    const recorded = await recordImport({
      store: input.store ?? new SqlImportStore(),
      importId: randomUUID(),
      ...(input.grabId === undefined ? {} : { grabId: input.grabId }),
      ...(input.source === undefined ? {} : { source: input.source }),
      ...(decisionId === undefined ? {} : { decisionId }),
      placeOnly,
      // For an authorised request this is the resolved root the planner checked.
      targetRoot: planned.roots.libraryRoot,
      plan: planned,
      place: () => placeImport(planned, input.place ?? {}),
      ...(input.record === undefined ? {} : { record: input.record }),
    });

    const recording: ImportRecordingView =
      recorded.recording.reason === null
        ? { status: recorded.recording.status, entries: recorded.recording.entries }
        : {
            status: recorded.recording.status,
            reason: recorded.recording.reason,
            entries: recorded.recording.entries,
          };

    return {
      planned,
      placed: recorded.placed,
      refused: recorded.refused,
      dryRun: false,
      recording,
      importId: recorded.record.id,
      importState: recorded.record.state,
      failure: recorded.failure,
    };
  } finally {
    // The temporary extraction is this attempt's own scratch space. Placed
    // files are links, copies or renames that no longer need it, and leaving it
    // behind would grow the download root on every packed import.
    if (planning.unpackedRoot !== null) {
      try {
        await fs.rm(planning.unpackedRoot, { recursive: true, force: true });
      } catch (error) {
        // A leftover scratch folder grows the download root on every attempt,
        // so a failure here is worth a line even though the import is done.
        loggerFor("import.unpack").warn("unpack scratch folder could not be removed", {
          root: planning.unpackedRoot,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
}

interface PlannedRequest {
  readonly plan: ImportPlan;
  /** The temporary extraction this attempt must remove, or null for none. */
  readonly unpackedRoot: string | null;
}

interface UnpackedRequest {
  readonly request: ImportRequest;
  readonly refusals: readonly ImportRefusalReport[];
  readonly root: string | null;
}

/**
 * Unpack a packed release before anything plans it.
 *
 * A download that holds no media file and at least one archive is the shape a
 * scene release has: the downloader wrote a container and the content is
 * inside it. Extraction happens beside the download, into a folder this
 * attempt creates and removes, so every source the planner reads is still
 * under the download root it was given and the downloader's own files are
 * never touched.
 *
 * A dry run writes nothing, so it answers with one `archive-required` refusal
 * per archive rather than a plan it did not compute. That is a refusal an
 * operator can read: the file is not "not a media file", it is a container
 * that an apply will open.
 */
/** Uncompressed bytes a listing will write; a directory costs nothing. */
function sumBytes(values: Iterable<number>): number {
  let total = 0;
  for (const value of values) total += value;
  return total;
}

/**
 * The files one reader produced that the planner may place, named against the
 * folder they were extracted into. Both readers answer the same shape, so this
 * runs once for either — the archive's own names decide, not the reader.
 */
function plannableFiles(
  files: readonly { readonly relativeName: string; readonly sizeBytes: number }[],
  staging: string,
): ImportCandidate[] {
  const kept: ImportCandidate[] = [];
  for (const file of files) {
    if (!isPlannableFile(file.relativeName)) continue;
    kept.push({
      sourcePath: path.join(staging, file.relativeName),
      relativeName: file.relativeName,
      sizeBytes: file.sizeBytes,
    });
  }
  return kept;
}

async function unpackPackedRelease(
  request: ImportRequest,
  dryRun: boolean,
  resolveTool: () => Promise<ArchiveTool | null>,
): Promise<UnpackedRequest> {
  const packed = packedRelease(request.files);
  if (!packed.packed) return { request, refusals: [], root: null };

  if (dryRun) {
    return {
      request: { ...request, files: [] },
      root: null,
      refusals: packed.archives.map(
        (archive): ImportRefusalReport => ({
          path: archive,
          code: "archive-required",
          message: `"${archive}" holds the release and no media file sits beside it; an apply unpacks it into a temporary folder next to the download, and a dry run writes nothing`,
        }),
      ),
    };
  }

  const started = Date.now();
  const log = loggerFor("import.unpack");
  const root = await fs.mkdtemp(path.join(request.downloadRoot, ".freebootarr-unpack-"));
  const content = path.join(root, "content");
  await fs.mkdir(content, { recursive: true });
  const limits = unpackLimitsFromConfig();
  const margin = unpackSpaceMarginBytes();
  const tool = await resolveTool();
  const refusals: ImportRefusalReport[] = [];
  const unpacked: ImportCandidate[] = [];

  // One folder per set, because a listing verified against a folder must not
  // see another set's files; everything is moved into `content` afterwards, so
  // the planner still reads one root with the archive's own names inside it.
  for (const [index, archive] of packed.archives.entries()) {
    const staging = path.join(root, `set-${index}`);
    const plan = await planUnpack(archive, limits);

    if (plan.kind === "zip") {
      log.debug("release opened", { archive, via: "builtin" });
      const space = unpackSpaceRefusal(
        archive,
        sumBytes(plan.entries.map((entry) => entry.uncompressedSize)),
        await freeBytesAt(root),
        margin,
      );
      if (space !== null) {
        refusals.push(space);
        continue;
      }
      const extraction = await extractUnpacked(plan, staging, limits);
      refusals.push(...plan.refusals, ...extraction.refusals);
      unpacked.push(...plannableFiles(extraction.extracted, staging));
      continue;
    }

    // The built-in reader said no. That is not the end of the story when an
    // external tool is configured: 7-Zip reads the formats this process cannot
    // (7z, compressed or solid RAR, bzip2, xz) and also the ZIP shapes the
    // built-in reader refuses (zip64, zip with an exotic method).
    if (tool === null) {
      log.warn("release refused", { archive, codes: [plan.refusal.code, "archive-unsupported"] });
      refusals.push(plan.refusal);
      refusals.push({
        path: archive,
        code: "archive-unsupported",
        message: `"${archive}" needs an external unpacker and none is available; install 7-Zip (the product image includes it) or let the download client unpack the release`,
      });
      continue;
    }
    const listed = await tool.list(archive, limits);
    if (!listed.ok) {
      log.warn("release refused", { archive, codes: [listed.refusal.code], tool: tool.id });
      refusals.push(plan.refusal, listed.refusal);
      continue;
    }
    if (listed.listing.refusals.length > 0) {
      // Anything the listing refused refuses the set: extracting the good half
      // of a broken release is not an import, it is a guess.
      log.warn("release refused at listing", {
        archive,
        codes: [...new Set(listed.listing.refusals.map((refusal) => refusal.code))],
      });
      refusals.push(plan.refusal, ...listed.listing.refusals);
      continue;
    }
    log.debug("release opened", { archive, via: tool.id });
    const space = unpackSpaceRefusal(
      archive,
      sumBytes(
        listed.listing.entries.filter((entry) => !entry.directory).map((entry) => entry.sizeBytes),
      ),
      await freeBytesAt(root),
      margin,
    );
    if (space !== null) {
      refusals.push(space);
      continue;
    }
    const extraction = await tool.extract(listed.listing, staging);
    if (!extraction.ok) {
      log.warn("release refused after extraction", {
        archive,
        code: extraction.refusal.code,
      });
      refusals.push(plan.refusal, extraction.refusal);
      continue;
    }
    unpacked.push(...plannableFiles(extraction.files, staging));
  }

  const files: ImportCandidate[] = [];
  for (const file of unpacked) {
    const target = path.join(content, file.relativeName);
    await fs.mkdir(path.dirname(target), { recursive: true });
    try {
      // A link then an unlink: never a replace, so two archives that name the
      // same file are a refusal instead of one set silently overwriting another.
      await fs.link(file.sourcePath, target);
      await fs.unlink(file.sourcePath);
    } catch (error) {
      refusals.push({
        path: file.sourcePath,
        code: "archive-entry-unsafe",
        message: `"${file.relativeName}" is unpacked by more than one archive; only one copy would be placed`,
      });
      if ((error as { code?: unknown } | null)?.code !== "EEXIST") {
        refusals[refusals.length - 1] = {
          path: file.sourcePath,
          code: "archive-damaged",
          message: `the unpacked file "${file.relativeName}" could not be moved into place: ${String(error)}`,
        };
      }
      continue;
    }
    files.push({ ...file, sourcePath: target });
  }

  log.info("release unpacked", {
    archives: packed.archives.length,
    files: files.length,
    refused: refusals.length,
    codes: [...new Set(refusals.map((refusal) => refusal.code))],
    elapsedMs: Date.now() - started,
  });

  return {
    // The extraction becomes this attempt's download root: a candidate's
    // `sourcePath` must be the reported `relativeName` under the root it was
    // reported against, and after unpacking that root is the folder we just
    // wrote. The library target still comes from the archive's own names.
    request: { ...request, files, downloadRoot: content },
    refusals,
    root,
  };
}

async function planRequest(input: ImportRunInput): Promise<PlannedRequest> {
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
  const mapped = withClientPaths(withMediaRoot, input.providers, input.source === "grab");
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
