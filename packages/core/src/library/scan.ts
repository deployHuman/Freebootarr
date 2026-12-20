/**
 * The scan: read the roots, identify what is there, write the preview.
 *
 * The only writes are `library_scan*` rows. No media file is opened for writing,
 * no library row is created, and a cancel leaves the tree exactly as it was.
 * That is what makes a first look safe: the cheapest, reversible step comes
 * first, and adoption is a person's second act.
 *
 * A scan is bounded in four dimensions — files, depth, time and metadata
 * lookups — and every bound is reported when it fires. It is repeatable: the
 * same bytes at the same path produce the same item on a rescan, because the
 * row's identity is the filesystem's and its uniqueness is `(scan, path)`.
 */

import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

import { CONFIG } from "../config/index.js";
import { appendEvent } from "../events.js";
import {
  enabledMediaTypes,
  libraryRootFor,
} from "../media/index.js";
import { isMediaType, MEDIA_TYPES, type MediaType } from "../domain.js";
import { effectiveSettings } from "../settings.js";
import type { Settings } from "../settings/specs.js";
import { loggerFor } from "../logs/root.js";
import { MEDIA_EXTENSIONS, VIDEO_EXTENSIONS } from "../import/guard.js";
import {
  failInterruptedScans,
  insertScan,
  insertScanItems,
  selectScanCount,
  selectScanItemRowsById,
  selectScanRow,
  selectScanRows,
  scanFromRow,
  scanItemFromRow,
  scanPage,
  finishScan,
  type ScanItemInsert,
} from "../persist/library-scan.js";
import {
  albumFolderOf,
  identifyFiles,
  type IdentifiedFile,
  type IdentifyRefusal,
} from "./identify.js";
import type { FingerprintProvider } from "./fingerprint.js";
import type { IdentitySource } from "./identity-source.js";
import { metadataReleaseLookup, type ReleaseLookup } from "./lookup.js";
import { defaultAdoptionRater, type AdoptionRater } from "./rating.js";
import type {
  LibraryScan,
  LibraryScanList,
  LibraryScanPage,
  LibraryScanQuery,
  LibraryScanRequest,
  ScanRoot,
  ScanRootInput,
} from "./scan-types.js";
import { walkLibraryRoot, type WalkedFile } from "./walk.js";

const AUDIO_EXTENSIONS: ReadonlySet<string> = new Set(
  MEDIA_EXTENSIONS.filter(
    (extension) => !(VIDEO_EXTENSIONS as readonly string[]).includes(extension),
  ),
);
const VIDEO: ReadonlySet<string> = new Set(VIDEO_EXTENSIONS);

export interface LibraryScanDeps {
  readonly rater?: AdoptionRater | undefined;
  /** MusicBrainz, already throttled and cached by the metadata composition. */
  readonly metadata?: { readonly provider: Parameters<typeof metadataReleaseLookup>[0] } | undefined;
  /** A direct rung-4 seam; tests pass a fake, production uses `metadata`. */
  readonly lookup?: ReleaseLookup | undefined;
  readonly fingerprint?: FingerprintProvider | undefined;
  /** Another app's own record, when the operator configured one. */
  readonly identitySource?: IdentitySource | undefined;
  readonly settings?: Settings | undefined;
  readonly clock?: (() => Date) | undefined;
  readonly now?: (() => number) | undefined;
  readonly signal?: AbortSignal | undefined;
  /**
   * Awaited between files. The route passes the foreground gate so a scan
   * yields to a person's request instead of queueing it behind a whole album.
   */
  readonly pause?: (() => Promise<void>) | undefined;
  readonly onProgress?: ((scan: LibraryScan) => void) | undefined;
  /**
   * Runs after the walk reaches a terminal state. The scan itself never writes
   * library rows; composition uses this seam for the opt-in auto-import and
   * metadata refresh. It is awaited by `runLibraryScan` and left in the
   * background by `startLibraryScan`, which already returned to the caller.
   */
  readonly onFinished?:
    | ((scan: LibraryScan, request: LibraryScanRequest) => Promise<void> | void)
    | undefined;
}

export class LibraryScanBusyError extends Error {
  readonly scanId: string;

  constructor(scanId: string) {
    super(`a library scan is already running: ${scanId}`);
    this.name = "LibraryScanBusyError";
    this.scanId = scanId;
  }
}

export class LibraryScanRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LibraryScanRequestError";
  }
}

interface RootGroup {
  readonly realPath: string;
  readonly mediaTypes: readonly MediaType[];
}

interface PreparedScan {
  readonly roots: readonly ScanRoot[];
  readonly groups: readonly RootGroup[];
  readonly mediaTypes: readonly MediaType[];
  readonly fingerprint: boolean;
  readonly warnings: readonly string[];
}

const active = new Map<string, AbortController>();

function nowIso(deps: LibraryScanDeps): string {
  return (deps.clock?.() ?? new Date()).toISOString();
}

function typesOf(root: ScanRoot): MediaType {
  return root.mediaType;
}

async function statRoot(root: ScanRootInput): Promise<ScanRoot> {
  if (!isMediaType(root.mediaType)) {
    throw new LibraryScanRequestError(
      `root media type must be one of ${MEDIA_TYPES.join(", ")}`,
    );
  }
  if (typeof root.path !== "string" || !path.isAbsolute(root.path)) {
    throw new LibraryScanRequestError("a scan root must be an absolute path");
  }
  const resolved = path.resolve(root.path);
  try {
    const real = await fs.realpath(resolved);
    const stat = await fs.stat(real);
    if (!stat.isDirectory()) {
      return { path: resolved, mediaType: root.mediaType, realPath: null, error: "not a directory" };
    }
    return { path: resolved, mediaType: root.mediaType, realPath: real, error: null };
  } catch (error) {
    return {
      path: resolved,
      mediaType: root.mediaType,
      realPath: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function requestedTypes(request: LibraryScanRequest, settings: Settings): readonly MediaType[] {
  if (request.mediaTypes !== undefined) {
    const rawMediaTypes: unknown = request.mediaTypes;
    if (!Array.isArray(rawMediaTypes) || rawMediaTypes.length === 0) {
      throw new LibraryScanRequestError("mediaTypes must be a non-empty array when supplied");
    }
    const enabled = new Set(enabledMediaTypes(settings));
    for (const type of request.mediaTypes) {
      if (!isMediaType(type)) {
        throw new LibraryScanRequestError(`media type must be one of ${MEDIA_TYPES.join(", ")}`);
      }
      if (!enabled.has(type)) {
        throw new LibraryScanRequestError(`media type ${type} is disabled in settings`);
      }
    }
    return [...new Set(request.mediaTypes)];
  }
  return enabledMediaTypes(settings);
}

async function prepare(
  request: LibraryScanRequest,
  deps: LibraryScanDeps,
): Promise<PreparedScan> {
  const settings = deps.settings ?? effectiveSettings();
  const types = requestedTypes(request, settings);

  let roots: ScanRoot[];
  if (request.roots !== undefined) {
    if (!Array.isArray(request.roots) || request.roots.length === 0) {
      throw new LibraryScanRequestError("roots must be a non-empty array when supplied");
    }
    roots = await Promise.all(request.roots.map(statRoot));
  } else {
    roots = await Promise.all(
      types.map(async (mediaType) => {
        const configured = libraryRootFor(mediaType, settings);
        if (configured.trim().length === 0) {
          return {
            path: "",
            mediaType,
            realPath: null,
            error: `no library root is configured for ${mediaType}`,
          } satisfies ScanRoot;
        }
        return statRoot({ path: configured, mediaType });
      }),
    );
  }

  const byReal = new Map<string, MediaType[]>();
  for (const root of roots) {
    if (root.realPath === null) continue;
    const existing = byReal.get(root.realPath);
    if (existing === undefined) byReal.set(root.realPath, [root.mediaType]);
    else if (!existing.includes(root.mediaType)) existing.push(root.mediaType);
  }

  const warnings: string[] = [];
  for (const [realPath, shared] of byReal) {
    if (shared.length > 1) {
      warnings.push(`root-shared-between-media-types: ${realPath} (${shared.join(", ")})`);
    }
  }

  const fingerprintSetting = request.fingerprint ?? settings.library.fingerprint;
  const fingerprintWanted = fingerprintSetting && types.includes("music");
  let fingerprint = false;
  if (fingerprintWanted) {
    if (deps.fingerprint === undefined) {
      warnings.push("fingerprint-unavailable: no fingerprint provider is configured");
    } else {
      const available = await deps.fingerprint.available();
      if (available.ok) fingerprint = true;
      else warnings.push(`fingerprint-unavailable: ${available.reason}`);
    }
  }

  return {
    roots,
    groups: [...byReal.entries()].map(([realPath, mediaTypes]) => ({ realPath, mediaTypes })),
    mediaTypes: [...new Set(roots.map(typesOf))],
    fingerprint,
    warnings,
  };
}

function partition(
  files: readonly WalkedFile[],
  types: readonly MediaType[],
): Map<MediaType, WalkedFile[]> {
  const out = new Map<MediaType, WalkedFile[]>();
  for (const file of files) {
    const extension = path.extname(file.path).toLowerCase();
    let chosen: MediaType | null = null;
    if (AUDIO_EXTENSIONS.has(extension)) {
      if (types.includes("music")) chosen = "music";
    } else if (VIDEO.has(extension)) {
      if (types.includes("movie")) chosen = "movie";
      else if (types.includes("tv")) chosen = "tv";
    }
    if (chosen === null) continue;
    const list = out.get(chosen);
    if (list === undefined) out.set(chosen, [file]);
    else list.push(file);
  }
  return out;
}

function itemOf(identified: IdentifiedFile, mediaType: MediaType): ScanItemInsert {
  return {
    path: identified.file.path,
    mediaType,
    sizeBytes: identified.file.stat.size,
    identity: {
      dev: identified.file.stat.dev,
      ino: identified.file.stat.ino,
      mtimeMs: identified.file.stat.mtimeMs,
      sizeBytes: identified.file.stat.size,
    },
    rung: identified.rung,
    confidence: identified.confidence,
    subject: identified.subject,
    action: identified.action,
    reason: identified.reason,
    facts: identified.facts,
  };
}

function mediaTypeForFile(file: string, fallback: MediaType, types: readonly MediaType[]): MediaType {
  const extension = path.extname(file).toLowerCase();
  if (AUDIO_EXTENSIONS.has(extension) && types.includes("music")) return "music";
  if (VIDEO.has(extension)) {
    if (types.includes("movie")) return "movie";
    if (types.includes("tv")) return "tv";
  }
  return fallback;
}

function itemsFor(
  identified: readonly IdentifiedFile[],
  fallback: MediaType,
  types: readonly MediaType[],
): ScanItemInsert[] {
  return identified.map((entry) =>
    itemOf(entry, mediaTypeForFile(entry.file.path, fallback, types)),
  );
}

function scanSettings(settings: Settings): {
  readonly maxFiles: number;
  readonly maxDepth: number;
  readonly timeBudgetMs: number;
  readonly lookupBudget: number;
  readonly lookupCandidates: number;
  readonly trackDurationToleranceMs: number;
  readonly batchSize: number;
  readonly readConcurrency: number;
  readonly foregroundResumeMs: number;
} {
  return {
    maxFiles: settings.library.max_files,
    maxDepth: settings.library.max_depth,
    timeBudgetMs: settings.library.time_budget_ms,
    lookupBudget: settings.library.lookup_budget,
    lookupCandidates: settings.library.lookup_candidates,
    trackDurationToleranceMs: settings.library.track_duration_tolerance_ms,
    batchSize: settings.library.scan_batch_size,
    readConcurrency: settings.library.read_concurrency,
    foregroundResumeMs: settings.library.foreground_resume_ms,
  };
}

/**
 * The files of one walk, cut into the units a scan identifies and records.
 *
 * A batch is a *write* and *progress* unit, not an identification unit. The
 * music rungs compare a whole album against a release — `compareDurations`
 * requires the same track count — so a fixed-count cut splits albums and turns
 * rung 4 into "no match" for whichever album straddles the boundary, and
 * records a partial `trackCount` besides. With a batch of 500 and a dozen files
 * per album that is roughly one album in forty.
 *
 * So a batch closes only **between** albums, and only once it has reached the
 * target size. An album larger than the size is its own batch: one album is the
 * smallest honest unit, and it is bounded by the largest album rather than by a
 * count. `keyOf` is null for media whose identification is per file, where a
 * plain count is the right cut.
 */
function batchesOf(
  files: readonly WalkedFile[],
  size: number,
  keyOf: ((file: string) => string) | null,
): WalkedFile[][] {
  const width = Math.max(1, Math.floor(size));
  if (keyOf === null) {
    const out: WalkedFile[][] = [];
    for (let offset = 0; offset < files.length; offset += width) {
      out.push(files.slice(offset, offset + width));
    }
    return out;
  }

  const out: WalkedFile[][] = [];
  let current: WalkedFile[] = [];
  let currentKey: string | null = null;
  for (const file of files) {
    const key = keyOf(file.path);
    if (current.length >= width && key !== currentKey) {
      out.push(current);
      current = [];
    }
    current.push(file);
    currentKey = key;
  }
  if (current.length > 0) out.push(current);
  return out;
}

async function execute(
  scanId: string,
  prepared: PreparedScan,
  deps: LibraryScanDeps,
  signal: AbortSignal,
): Promise<void> {
  const settings = deps.settings ?? effectiveSettings();
  const bounds = scanSettings(settings);
  const lookup: ReleaseLookup | undefined =
    deps.lookup ??
    (deps.metadata === undefined ? undefined : metadataReleaseLookup(deps.metadata.provider));
  const rater = deps.rater ?? defaultAdoptionRater();
  const warnings = [...prepared.warnings];
  // A refusal is counted, not repeated: one bad sidecar convention across a
  // library would otherwise add ten thousand identical warning lines to the
  // scan row and the event payload. The first path is kept so a person can go
  // and look at the file; the count is what says whether it is systemic.
  const fileRefusals = new Map<
    string,
    { count: number; firstPath: string; bytes?: number; cap?: number }
  >();
  // Five examples per reason, then a count. A denied root can produce one
  // refusal per entry; retaining and persisting all of them made the scan row
  // grow with the tree while telling a person nothing more than the first few.
  const WALK_REFUSAL_SAMPLES = 5;
  const walkRefusals = new Map<
    string,
    { samples: string[]; suppressed: number }
  >();
  const noteRefusal = (refusal: IdentifyRefusal): void => {
    const key = `${refusal.kind}:${refusal.reason}`;
    const existing = fileRefusals.get(key);
    if (existing !== undefined) {
      existing.count += 1;
      return;
    }
    fileRefusals.set(key, {
      count: 1,
      firstPath: refusal.path,
      ...(refusal.bytes === undefined ? {} : { bytes: refusal.bytes }),
      ...(refusal.cap === undefined ? {} : { cap: refusal.cap }),
    });
  };
  for (const root of prepared.roots) {
    if (root.error !== null) warnings.push(`root-unreadable: ${root.path || root.mediaType}: ${root.error}`);
  }
  let reason: string | null = null;
  let wrote = 0;
  const budget = { remaining: bounds.lookupBudget };
  const external = new Map<string, { subject: NonNullable<IdentifiedFile["subject"]>; reason: string }>();
  if (deps.identitySource !== undefined) {
    const loaded = await deps.identitySource.load();
    warnings.push(...loaded.warnings);
    for (const group of prepared.groups) {
      for (const entry of loaded.entries) {
        if (!group.mediaTypes.includes(entry.mediaType)) continue;
        external.set(path.join(group.realPath, entry.relativePath), {
          subject: entry.subject,
          reason: entry.reason,
        });
      }
    }
    if (loaded.stats.unmapped > 0) {
      warnings.push(
        `identity-source-unmapped: ${loaded.stats.unmapped} of ${loaded.stats.trackFiles} files were outside every source root`,
      );
    }
  }

  try {
    if (prepared.groups.length === 0) {
      finishScan({
        id: scanId,
        state: "failed",
        finishedAt: nowIso(deps),
        warnings,
        reason: "no readable library roots",
      });
      return;
    }
    for (const group of prepared.groups) {
      if (signal.aborted) throw new DOMException("scan cancelled", "AbortError");
      const remaining = bounds.maxFiles - wrote;
      if (remaining <= 0) {
        reason = `file cap reached (${bounds.maxFiles})`;
        warnings.push(`scan-stopped: ${reason}`);
        break;
      }
      const walked = await walkLibraryRoot(group.realPath, {
        maxFiles: Math.min(remaining, bounds.maxFiles),
        maxDepth: bounds.maxDepth,
        timeBudgetMs: bounds.timeBudgetMs,
        ...(signal === undefined ? {} : { signal }),
        ...(deps.now === undefined ? {} : { now: deps.now }),
      });
      for (const refusal of walked.refusals) {
        const entry = walkRefusals.get(refusal.reason) ?? { samples: [], suppressed: 0 };
        if (entry.samples.length < WALK_REFUSAL_SAMPLES) {
          entry.samples.push(`walk-refused: ${refusal.reason}: ${refusal.path}`);
        } else {
          entry.suppressed += 1;
        }
        walkRefusals.set(refusal.reason, entry);
      }
      if (walked.stopped !== null) {
        reason = walked.stopped === "max-files"
          ? `file cap reached (${bounds.maxFiles})`
          : walked.stopped === "time-budget"
            ? `time budget reached (${bounds.timeBudgetMs} ms)`
            : `depth cap reached (${bounds.maxDepth})`;
        warnings.push(`scan-stopped: ${reason}`);
      }

      const byType = partition(walked.files, group.mediaTypes);
      for (const [mediaType, files] of byType) {
        // Bounded by the batch, not by the root: what is recorded survives a
        // cancellation or a crash, and the preview fills while the walk is
        // still going instead of appearing all at once at the end.
        // A walk sorted by path keeps an album's files contiguous, including
        // the discs of a multi-disc release, so a boundary cut here is a cut
        // between albums.
        const batches = batchesOf(
          files,
          bounds.batchSize,
          mediaType === "music" ? albumFolderOf : null,
        );
        for (const batch of batches) {
          if (signal.aborted) throw new DOMException("scan cancelled", "AbortError");
          const identified = await identifyFiles(batch, {
            root: group.realPath,
            mediaType,
            rater,
            ...(lookup === undefined ? {} : { lookup }),
            ...(prepared.fingerprint && deps.fingerprint !== undefined
              ? { fingerprint: deps.fingerprint.identify, fingerprintEnabled: true }
              : { fingerprintEnabled: false }),
            ...(external.size === 0 ? {} : { external }),
            lookupBudget: budget,
            lookupCandidates: bounds.lookupCandidates,
            trackDurationToleranceMs: bounds.trackDurationToleranceMs,
            ...(deps.pause === undefined ? {} : { pause: deps.pause }),
            // The operator's value, not the shipped default: this is a published
            // setting and the one number a small NAS needs lowered.
            readConcurrency: bounds.readConcurrency,
            signal,
            onRefusal: noteRefusal,
          });
          const items = itemsFor(identified, mediaType, group.mediaTypes);
          insertScanItems(scanId, items);
          wrote += items.length;
          const scan = getLibraryScan(scanId);
          if (scan !== null) deps.onProgress?.(scan);
        }
      }

      if (walked.stopped !== null) break;
    }

    for (const entry of walkRefusals.values()) {
      warnings.push(...entry.samples);
      if (entry.suppressed > 0) {
        warnings.push(
          `walk-refused-summary: ${entry.suppressed} more entries of the same kind were not listed`,
        );
      }
    }
    for (const [key, tally] of fileRefusals) {
      const size =
        tally.bytes === undefined
          ? ""
          : `; first was ${tally.bytes} bytes` +
            (tally.cap === undefined ? "" : ` against a ${tally.cap}-byte cap`);
      warnings.push(
        `file-refused: ${tally.count} ${key}${size} (first: ${tally.firstPath})`,
      );
    }
    const state = signal.aborted ? "cancelled" : "done";
    const finished = finishScan({
      id: scanId,
      state,
      finishedAt: nowIso(deps),
      warnings,
      reason: signal.aborted ? "cancelled" : reason,
    });
    appendEvent({
      type: "library.scan.finished",
      actor: "core:library",
      subjectKind: "library-scan",
      subjectId: scanId,
      at: finished.finished_at ?? nowIso(deps),
      payload: {
        state,
        items: wrote,
        warnings: warnings.length,
        refusals: Object.fromEntries(
          [...fileRefusals].map(([key, tally]) => [key, tally.count]),
        ),
      },
    });
    loggerFor("library").info("library scan finished", {
      scanId,
      state,
      items: wrote,
      warnings: warnings.length,
      refusals: Object.fromEntries(
        [...fileRefusals].map(([key, tally]) => [key, tally.count]),
      ),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      finishScan({
        id: scanId,
        state: "cancelled",
        finishedAt: nowIso(deps),
        warnings,
        reason: "cancelled",
      });
      return;
    }
    finishScan({
      id: scanId,
      state: "failed",
      finishedAt: nowIso(deps),
      warnings,
      reason: error instanceof Error ? error.message : String(error),
    });
    loggerFor("library").error("library scan failed", {
      scanId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function notifyFinished(
  scanId: string,
  request: LibraryScanRequest,
  deps: LibraryScanDeps,
): Promise<void> {
  if (deps.onFinished === undefined) return;
  const scan = getLibraryScan(scanId);
  if (scan === null) return;
  try {
    await deps.onFinished(scan, request);
  } catch (error) {
    // A failed follow-up must not make a completed walk look failed. The scan
    // row is the evidence of what was read; the callback's own work reports or
    // records its own failure.
    loggerFor("library").error("library scan follow-up failed", {
      scanId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Run a scan to completion. A test uses this; the route uses `startLibraryScan`
 * so a request does not wait for a 200k-file walk.
 */
export async function runLibraryScan(
  request: LibraryScanRequest = {},
  deps: LibraryScanDeps = {},
): Promise<LibraryScan> {
  const prepared = await prepare(request, deps);
  const scanId = randomUUID();
  const controller = new AbortController();
  insertScan({
    id: scanId,
    startedAt: nowIso(deps),
    roots: prepared.roots,
    mediaTypes: prepared.mediaTypes,
    fingerprint: prepared.fingerprint,
  });
  active.set(scanId, controller);
  if (deps.signal !== undefined) {
    if (deps.signal.aborted) controller.abort();
    else deps.signal.addEventListener("abort", () => controller.abort(), { once: true });
  }
  try {
    await execute(scanId, prepared, deps, controller.signal);
  } finally {
    active.delete(scanId);
  }
  await notifyFinished(scanId, request, deps);
  const scan = getLibraryScan(scanId);
  if (scan === null) throw new Error(`scan ${scanId} disappeared`);
  return scan;
}

/**
 * Start a scan and return immediately. The row is inserted before the walk so
 * the preview has an id to show while it is still filling.
 */
export async function startLibraryScan(
  request: LibraryScanRequest = {},
  deps: LibraryScanDeps = {},
): Promise<LibraryScan> {
  if (active.size > 0) {
    const [scanId] = active.keys();
    throw new LibraryScanBusyError(scanId ?? "unknown");
  }
  // The slot is taken **before** the first await.
  //
  // `prepare` reads the roots and is asynchronous, so two requests arriving
  // together both passed the guard above, both walked the library — the exact
  // I/O the guard exists to prevent — and the second one's interrupted-scan
  // repair rewrote the first one's live row as `failed` mid-walk. A UI
  // double-click and a second tab are enough.
  const scanId = randomUUID();
  const controller = new AbortController();
  active.set(scanId, controller);
  let prepared: PreparedScan;
  let scan: LibraryScan | null;
  try {
    prepared = await prepare(request, deps);
    failInterruptedScans({
      finishedAt: nowIso(deps),
      reason: "interrupted: the process stopped before this scan finished",
      // This scan is ours and has not been inserted yet; anything else saying
      // `running` in this moment belongs to a process that is gone.
      activeIds: [...active.keys()],
    });
    if (deps.signal !== undefined) {
      if (deps.signal.aborted) controller.abort();
      else deps.signal.addEventListener("abort", () => controller.abort(), { once: true });
    }
    insertScan({
      id: scanId,
      startedAt: nowIso(deps),
      roots: prepared.roots,
      mediaTypes: prepared.mediaTypes,
      fingerprint: prepared.fingerprint,
    });
    scan = getLibraryScan(scanId);
    if (scan === null) throw new Error(`scan ${scanId} disappeared after its insert`);
  } catch (error) {
    // The slot is released here, not only around `prepare`: a refused insert
    // (a full disk, a lock held past `busy_timeout`) would otherwise leave a
    // controller in `active` that no code path removes, and every later start
    // would answer 409 "already running" about a scan with no row.
    active.delete(scanId);
    throw error;
  }
  void execute(scanId, prepared, deps, controller.signal).finally(() => {
    active.delete(scanId);
    void notifyFinished(scanId, request, deps);
  });
  return scan;
}

/**
 * Close scans that no live process is walking.
 *
 * A scan row is `running` until something finishes it. A restart therefore
 * leaves one claiming to run for ever — the page shows a progress count that
 * never moves, and a person reasonably concludes the scan is stuck rather than
 * gone. `startLibraryScan` already repairs this before it inserts a new row, but
 * that only helps the *next* scan; this is called at process start so the state
 * is honest the moment the service is up.
 *
 * Ownerless is the whole test: `active` is this process's map, and at start it
 * is empty, so every `running` row belongs to a process that is gone.
 */
export function recoverInterruptedScans(deps: LibraryScanDeps = {}): number {
  return failInterruptedScans({
    finishedAt: nowIso(deps),
    reason: "interrupted: the process stopped before this scan finished",
    activeIds: [...active.keys()],
  });
}

export function cancelLibraryScan(scanId: string, deps: LibraryScanDeps = {}): boolean {
  const controller = active.get(scanId);
  if (controller === undefined) return false;
  controller.abort();
  const scan = getLibraryScan(scanId);
  if (scan !== null && scan.state === "running") {
    finishScan({
      id: scanId,
      state: "cancelled",
      finishedAt: nowIso(deps),
      warnings: scan.warnings,
      reason: "cancelled",
    });
  }
  return true;
}

/** Whether this process currently owns a walk for the scan. */
export function isScanActive(scanId: string): boolean {
  return active.has(scanId);
}

export function getLibraryScan(scanId: string): LibraryScan | null {
  const row = selectScanRow(scanId);
  return row === undefined ? null : scanFromRow(row);
}

export function getLibraryScanPage(
  scanId: string,
  query: LibraryScanQuery = {},
): LibraryScanPage | null {
  const scan = getLibraryScan(scanId);
  return scan === null ? null : scanPage(scan, query);
}

export function listLibraryScans(options: {
  readonly limit?: number;
  readonly offset?: number;
} = {}): LibraryScanList {
  const limit = Math.min(
    Math.max(Math.trunc(options.limit ?? CONFIG.list.defaultLimit.default), 1),
    CONFIG.list.maxLimit.default,
  );
  const offset = Math.max(Math.trunc(options.offset ?? 0), 0);
  const rows = selectScanRows(limit, offset);
  return {
    scans: rows.map(scanFromRow),
    page: { limit, offset, returned: rows.length, total: selectScanCount() },
  };
}

export function libraryScanCount(): number {
  return selectScanCount();
}

/**
 * The rows an adopt or organise references by id. Returning the stored rows
 * rather than the request's ids is the point: what a person approved is what
 * runs.
 */
export function scanItemsById(scanId: string, ids: readonly number[]) {
  return selectScanItemRowsById(scanId, ids).map(scanItemFromRow);
}
