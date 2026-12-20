/**
 * Placement: the only module that writes.
 *
 * The chain is move → hardlink → copy and `placed[].how` records the
 * mechanism that actually held, so a fallback is visible instead of implied.
 * A link is the normal success: instant, free, and one inode behind the
 * library name and the seeding name. A copy is the fallback, and it never
 * writes at the final name — bytes go to a dot-prefixed, non-media temporary
 * in the destination directory, are flushed and closed, and only then does the
 * final name appear through an operation that cannot replace. A process crash
 * therefore leaves a dot file the next sweep can find, never a short file that
 * looks imported.
 *
 * A target that appeared after planning is adopted only when it is provably
 * the same content — the same inode, or the same size with every byte equal. A
 * name is not evidence, and a size alone is not either. `placed[].adopted`
 * records that case, so a re-import of an unchanged file says "already
 * present" instead of claiming a placement it did not perform.
 *
 * The refusal union has no generic I/O code: an unexpected filesystem error is
 * reported as `protected` (the destination refused the write) with the OS
 * error in the message, because a caller must still see a recorded reason
 * rather than a silent skip.
 */

import { randomUUID } from "node:crypto";
import { errnoOf, isMissing } from "../errors.js";
import { promises as fs, type Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

import { lstatOrNull } from "../fs/lstat.js";
import { freeBytesAt, isSameInode, isWithinRoot, sameContent } from "./plan.js";
import { safeSameContent } from "./guard.js";
import { fileIdentity, isExpectedFile } from "./identity.js";
import { holdDirectoryFor, holdTimestampPath, upgradeTemporaryFor } from "./target.js";
import type { Logger } from "../logs/logger.js";
import { loggerFor } from "../logs/root.js";
import type {
  FileIdentity,
  ImportPlan,
  ImportRefusal,
  ImportRefusalReport,
  PlacementResult,
  PlanStep,
} from "./types.js";

const COPY_CHUNK = 1 << 20;

/** A link failure that means "this filesystem will not link", never "try something else first". */
const LINK_FALLBACK_ERRORS: ReadonlySet<string> = new Set([
  "EXDEV",
  "EPERM",
  "ENOTSUP",
  "EMLINK",
]);

export interface PlaceOperations {
  /** Replacement for `fs.link`; the seam that proves the copy fallback. */
  readonly link?: (from: string, to: string) => Promise<void>;
  /** Free bytes at a directory; `null` when the platform cannot say. */
  readonly freeBytes?: (directory: string) => Promise<number | null>;
  /** Called after each chunk written to a temporary; throwing shapes a crash. */
  readonly afterWrite?: (bytesWritten: number) => void;
  /** Injectable so a test can pass `NOOP_LOGGER`; defaults to the process root. */
  readonly logger?: Logger;
}

export interface PlaceOutcome {
  readonly placed: PlacementResult[];
  readonly refused: ImportRefusalReport[];
}

type Mechanism = "move" | "link" | "copy";

type Attempt =
  | {
      readonly type: "placed";
      readonly how: PlacementResult["how"];
      readonly bytes: number;
      readonly identity: FileIdentity;
      /** False when the target was adopted, so a move must not remove the source. */
      readonly owned: boolean;
    }
  | { readonly type: "fallback" }
  | { readonly type: "refused"; readonly code: ImportRefusal; readonly message: string };

type RefusedStep = { readonly refusal: ImportRefusalReport };
type StepOutcome = { readonly placement: PlacementResult } | RefusedStep;


function isLinkFallback(error: unknown): boolean {
  const code = errnoOf(error);
  return code !== null && LINK_FALLBACK_ERRORS.has(code);
}

function describe(error: unknown): string {
  const code = errnoOf(error);
  const message = error instanceof Error ? error.message : String(error);
  return code === null ? message : `${code}: ${message}`;
}

/** ENOSPC and EROFS get their own refusals; everything else is the destination refusing. */
function refusalFor(error: unknown): ImportRefusal {
  const code = errnoOf(error);
  if (code === "ENOSPC") return "no-space";
  if (code === "EROFS") return "library-read-only";
  return "protected";
}

async function linkFile(from: string, to: string): Promise<void> {
  // `fs.link` does not follow symlinks; the plan resolves a followed source to
  // its real path precisely so this stays a link between regular files.
  await fs.link(from, to);
}

type Resolution =
  | { readonly kind: "adopted"; readonly how: PlacementResult["how"]; readonly identity: FileIdentity }
  | { readonly kind: "placed" }
  | { readonly kind: "retry" }
  | { readonly kind: "taken" };

/**
 * Decide what an unexpectedly present target is. The target may vanish again
 * between the failing operation and this check, which is a retry, not a
 * refusal.
 */
async function resolveConflict(
  source: string,
  target: string,
  sourceStat: Stats,
): Promise<Resolution> {
  let targetStat: Stats | null;
  try {
    targetStat = await fs.lstat(target);
  } catch (error) {
    return isMissing(error) ? { kind: "retry" } : { kind: "taken" };
  }
  if (targetStat === null || !targetStat.isFile()) return { kind: "taken" };
  const identity = fileIdentity(targetStat);
  if (isSameInode(sourceStat, targetStat)) return { kind: "adopted", how: "link", identity };
  if (targetStat.size === sourceStat.size) {
    try {
      if (await sameContent(source, target)) return { kind: "adopted", how: "copy", identity };
    } catch {
      // Unreadable is not identical: refuse rather than adopt on a guess.
      return { kind: "taken" };
    }
  }
  return { kind: "taken" };
}

/** One process-wide lock: the fallback rename is the only check-then-act left. */
let finalizeQueue: Promise<unknown> = Promise.resolve();

function withFinalizeLock<T>(work: () => Promise<T>): Promise<T> {
  const next = finalizeQueue.then(work, work);
  finalizeQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

/**
 * Give a flushed temporary its final name when the filesystem cannot link it.
 * Absence is re-checked inside the lock; `rename` is only reached when nothing
 * is there.
 */
function renameUnderLock(
  temporary: string,
  target: string,
  source: string,
  sourceStat: Stats,
): Promise<Resolution> {
  return withFinalizeLock(async () => {
    let present: Stats | null;
    try {
      present = await fs.lstat(target);
    } catch (error) {
      if (!isMissing(error)) throw error;
      present = null;
    }
    if (present === null) {
      await fs.rename(temporary, target);
      return { kind: "placed" };
    }
    return resolveConflict(source, target, sourceStat);
  });
}

async function attemptLink(
  source: string,
  target: string,
  sourceStat: Stats,
  link: (from: string, to: string) => Promise<void>,
): Promise<Attempt> {
  for (let tries = 0; tries < 2; tries += 1) {
    try {
      await link(source, target);
      return { type: "placed", how: "link", bytes: sourceStat.size, identity: fileIdentity(sourceStat), owned: true };
    } catch (error) {
      if (errnoOf(error) !== "EEXIST") {
        if (isLinkFallback(error)) return { type: "fallback" };
        return {
          type: "refused",
          code: refusalFor(error),
          message: `linking "${source}" to "${target}" failed: ${describe(error)}`,
        };
      }
      const resolution = await resolveConflict(source, target, sourceStat);
      if (resolution.kind === "retry") continue;
      if (resolution.kind === "adopted") {
        return {
          type: "placed",
          how: resolution.how,
          bytes: sourceStat.size,
          identity: resolution.identity,
          owned: false,
        };
      }
      return {
        type: "refused",
        code: "target-exists",
        message: `"${target}" appeared with different content after planning; import never overwrites`,
      };
    }
  }
  return {
    type: "refused",
    code: "target-exists",
    message: `"${target}" kept reappearing while it was compared; it was not adopted`,
  };
}

/**
 * A move is a rename that cannot replace. `rename(2)` replaces silently, so the
 * no-replace primitive is a link followed by removing the source name.
 */
async function attemptMove(
  source: string,
  target: string,
  sourceStat: Stats,
  link: (from: string, to: string) => Promise<void>,
): Promise<Attempt> {
  const linked = await attemptLink(source, target, sourceStat, link);
  if (linked.type !== "placed") return linked;
  if (!linked.owned) return linked;
  try {
    const [current, published] = await Promise.all([lstatOrNull(source), lstatOrNull(target)]);
    if (published === null || !isExpectedFile(published, linked.identity) ||
      (current !== null && !isExpectedFile(current, linked.identity))) {
      return {
        type: "refused",
        code: "protected",
        message: `"${source}" or its new link changed during the move; the source was not removed`,
      };
    }
    if (current === null) return { ...linked, how: "move" };
    await fs.unlink(source);
  } catch (error) {
    // A source another worker already removed makes this a completed move; any
    // other failure leaves the downloader's name in place, so `how` must say
    // "link" rather than claim a move that did not happen.
    return errnoOf(error) === "ENOENT"
      ? { ...linked, how: "move" }
      : linked;
  }
  return { ...linked, how: "move" };
}

async function copyInto(
  source: string,
  destination: FileHandle,
  expected: FileIdentity,
  afterWrite?: (bytesWritten: number) => void,
): Promise<number> {
  const reader = await fs.open(source, "r");
  try {
    if (!isExpectedFile(await reader.stat(), expected)) {
      throw new Error("the source changed before it could be copied");
    }
    const buffer = Buffer.allocUnsafe(COPY_CHUNK);
    let offset = 0;
    for (;;) {
      const { bytesRead } = await reader.read(buffer, 0, COPY_CHUNK, offset);
      if (bytesRead === 0) break;
      let written = 0;
      while (written < bytesRead) {
        const { bytesWritten } = await destination.write(
          buffer,
          written,
          bytesRead - written,
          offset + written,
        );
        written += bytesWritten;
      }
      offset += bytesRead;
      afterWrite?.(offset);
    }
    if (!isExpectedFile(await reader.stat(), expected)) {
      throw new Error("the source changed while it was copied");
    }
    return offset;
  } finally {
    await reader.close();
  }
}

async function attemptCopy(
  source: string,
  target: string,
  sourceStat: Stats,
  operations: PlaceOperations,
  freeBytes: (directory: string) => Promise<number | null>,
  link: (from: string, to: string) => Promise<void>,
): Promise<Attempt> {
  const directory = path.dirname(target);
  const available = await freeBytes(directory);
  if (available !== null && available < sourceStat.size) {
    return {
      type: "refused",
      code: "no-space",
      message: `"${directory}" has ${available} bytes free; the copy needs ${sourceStat.size}`,
    };
  }

  // Dot-prefixed and not media: media servers ignore it and so must our scan.
  const temporary = path.join(directory, `.freebootarr-${randomUUID()}.tmp`);
  let handle: FileHandle | null = null;
  try {
    handle = await fs.open(temporary, "wx", 0o666);
    const copied = await copyInto(source, handle, fileIdentity(sourceStat), operations.afterWrite);
    await handle.sync();
    await handle.close();
    handle = null;

    if (copied !== sourceStat.size) {
      return {
        type: "refused",
        code: "not-a-regular-file",
        message: `"${source}" changed while it was copied (${copied} of ${sourceStat.size} bytes)`,
      };
    }

    const identity = fileIdentity(await fs.lstat(temporary));
    for (let tries = 0; tries < 2; tries += 1) {
      try {
        await link(temporary, target);
        return { type: "placed", how: "copy", bytes: copied, identity, owned: true };
      } catch (error) {
        if (errnoOf(error) === "EEXIST") {
          const resolution = await resolveConflict(source, target, sourceStat);
          if (resolution.kind === "retry") continue;
          if (resolution.kind === "adopted") {
            return { type: "placed", how: resolution.how, bytes: copied, identity: resolution.identity, owned: false };
          }
          return {
            type: "refused",
            code: "target-exists",
            message: `"${target}" appeared with different content after planning; import never overwrites`,
          };
        }
        if (isLinkFallback(error)) {
          const resolution = await renameUnderLock(temporary, target, source, sourceStat);
          if (resolution.kind === "placed") {
            return { type: "placed", how: "copy", bytes: copied, identity, owned: true };
          }
          if (resolution.kind === "adopted") {
            return { type: "placed", how: resolution.how, bytes: copied, identity: resolution.identity, owned: false };
          }
          return {
            type: "refused",
            code: "target-exists",
            message: `"${target}" appeared with different content after planning; import never overwrites`,
          };
        }
        throw error;
      }
    }
    return {
      type: "refused",
      code: "target-exists",
      message: `"${target}" kept reappearing while it was compared; it was not adopted`,
    };
  } catch (error) {
    return {
      type: "refused",
      code: refusalFor(error),
      message: `copying "${source}" to "${target}" failed: ${describe(error)}`,
    };
  } finally {
    if (handle !== null) await handle.close().catch(() => undefined);
    // No-op after the temporary became the target; the cleanup for every
    // failure, so a half-written file never keeps a visible name.
    await fs.rm(temporary, { force: true }).catch(() => undefined);
  }
}

async function placeStep(
  step: PlanStep,
  operations: PlaceOperations,
  roots: { downloadRoot: string; libraryRoot: string },
): Promise<RefusedStep | { readonly placement: PlacementResult; readonly identity: FileIdentity }> {
  const source = step.from;
  const target = step.to;
  const refuse = (code: ImportRefusal, message: string): RefusedStep => ({
    refusal: { path: source, code, message },
  });

  // `lstat`, not `stat`: a source that became a symlink after planning must be
  // refused here, or the library receives a link to an arbitrary host file.
  let sourceStat: Stats;
  try {
    sourceStat = await fs.lstat(source);
  } catch (error) {
    return refuse("not-a-regular-file", `the source cannot be read: ${describe(error)}`);
  }
  if (!sourceStat.isFile()) {
    return refuse(
      "not-a-regular-file",
      sourceStat.isSymbolicLink()
        ? "the source became a symlink after planning"
        : "the source is not a regular file",
    );
  }
  if (step.expectedSource !== undefined && !isExpectedFile(sourceStat, step.expectedSource)) {
    return refuse("not-a-regular-file", "the source changed after planning");
  }

  try {
    await fs.mkdir(path.dirname(target), { recursive: true });
  } catch (error) {
    return refuse(
      refusalFor(error),
      `the destination directory cannot be created: ${describe(error)}`,
    );
  }

  // Re-check containment now that the directory exists: a parent swapped for a
  // symlink between plan and place would otherwise redirect the write.
  try {
    const realTargetDirectory = await fs.realpath(path.dirname(target));
    if (!isWithinRoot(roots.libraryRoot, realTargetDirectory)) {
      return refuse(
        "outside-library-root",
        `"${realTargetDirectory}" is outside the library root after resolving links`,
      );
    }
    const realSourceParent = await fs.realpath(path.dirname(source));
    if (!isWithinRoot(roots.downloadRoot, realSourceParent)) {
      return refuse(
        "outside-download-root",
        `"${realSourceParent}" is outside the download root after resolving links`,
      );
    }
  } catch (error) {
    return refuse("protected", `the paths cannot be verified: ${describe(error)}`);
  }

  let existing: Stats | null;
  try {
    existing = await lstatOrNull(target);
  } catch (error) {
    return refuse("protected", `the target cannot be inspected: ${describe(error)}`);
  }
  if (existing !== null) {
    if (existing.isDirectory()) {
      return refuse("target-is-directory", `"${target}" is a directory`);
    }
    if (!existing.isFile()) {
      return refuse("target-exists", `"${target}" exists and is not a regular file`);
    }
    if (isSameInode(sourceStat, existing)) {
      return {
        placement: { path: target, how: "link", bytes: sourceStat.size, adopted: true },
        identity: fileIdentity(existing),
      };
    }
    if (existing.size === sourceStat.size && (await safeSameContent(source, target))) {
      return {
        placement: { path: target, how: "copy", bytes: sourceStat.size, adopted: true },
        identity: fileIdentity(existing),
      };
    }
    return refuse(
      "target-exists",
      `"${target}" appeared with different content after planning; import never overwrites`,
    );
  }

  const link = operations.link ?? linkFile;
  const freeBytes = operations.freeBytes ?? freeBytesAt;
  const chain: Mechanism[] =
    step.kind === "move"
      ? ["move", "link", "copy"]
      : step.kind === "copy"
        ? ["copy"]
        : ["link", "copy"];

  for (const mechanism of chain) {
    const attempt =
      mechanism === "move"
        ? await attemptMove(source, target, sourceStat, link)
        : mechanism === "link"
          ? await attemptLink(source, target, sourceStat, link)
          : await attemptCopy(source, target, sourceStat, operations, freeBytes, link);

    if (attempt.type === "fallback") continue;
    if (attempt.type === "refused") return refuse(attempt.code, attempt.message);
    return {
      placement: {
        path: target,
        how: attempt.how,
        bytes: attempt.bytes,
        adopted: !attempt.owned,
      },
      identity: attempt.identity,
    };
  }

  return refuse("protected", `no placement mechanism succeeded for "${target}"`);
}

/**
 * Rename a path without ever replacing an occupied name.
 *
 * `fs.rename` silently overwrites on POSIX, which is the exact data loss this
 * module exists to prevent, so the rename is a link followed by an unlink: the
 * link fails with `EEXIST` while the name is taken, before anything is unlinked.
 * `EXDEV` is reported, never worked around — a cross-device "rename"
 * would have to copy and delete, and a delete is not a step this module has.
 */
async function renameNoReplace(
  from: string,
  to: string,
  expected?: FileIdentity,
  beforeUnlink?: () => Promise<void>,
): Promise<{ ok: true } | { ok: false; reason: "taken" | "cross-device" | "changed" | "failed"; message: string }> {
  let identity: FileIdentity;
  try {
    const source = await fs.lstat(from);
    if (!source.isFile() || (expected !== undefined && !isExpectedFile(source, expected))) {
      return { ok: false, reason: "changed", message: `"${from}" no longer names the planned file` };
    }
    identity = fileIdentity(source);
    await fs.link(from, to);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") return { ok: false, reason: "taken", message: `"${to}" is occupied` };
    if (code === "EXDEV") {
      return {
        ok: false,
        reason: "cross-device",
        message: `"${from}" and "${to}" are on different filesystems`,
      };
    }
    return { ok: false, reason: "failed", message: describe(error) };
  }
  try {
    await beforeUnlink?.();
    const [current, linked] = await Promise.all([fs.lstat(from), fs.lstat(to)]);
    if (!isExpectedFile(current, identity) || !isExpectedFile(linked, identity)) {
      return { ok: false, reason: "changed", message: `"${from}" changed while it was linked` };
    }
    await fs.unlink(from);
  } catch (error) {
    // The new link may exist, but an unsuccessful verification or metadata
    // write never removes the old name.
    return { ok: false, reason: "failed", message: `"${from}" could not be released: ${describe(error)}` };
  }
  return { ok: true };
}

async function stampHold(hold: string): Promise<void> {
  const marker = holdTimestampPath(hold);
  const temporary = `${marker}.${randomUUID()}.tmp`;
  try {
    // Timestamp a separate inode: changing the held copy's mtime would also
    // change the downloader's seeding file when they are hardlinked.
    await fs.writeFile(temporary, "", { flag: "wx", mode: 0o600 });
    await fs.rename(temporary, marker);
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
  }
}

/**
 * Move the file currently at the library name into the hold directory.
 *
 * The hold is created before anything is placed, so a crash between the two
 * leaves the previous copy complete under a name a person can find.
 */
async function holdStep(
  step: PlanStep,
  roots: ImportPlan["roots"],
  staged?: { readonly from: string; readonly expectedSource: FileIdentity },
): Promise<StepOutcome> {
  const from = step.from;
  const to = step.to;
  if (!isWithinRoot(roots.libraryRoot, from) || from === roots.libraryRoot ||
    path.dirname(to) !== holdDirectoryFor(roots.libraryRoot, from)) {
    return { refusal: { path: from, code: "outside-library-root", message: "the hold is not under its library target" } };
  }
  try {
    const realTargetDirectory = await fs.realpath(path.dirname(from));
    if (!isWithinRoot(roots.libraryRoot, realTargetDirectory)) {
      return { refusal: { path: from, code: "outside-library-root", message: "the existing target now resolves outside the library root" } };
    }
  } catch (error) {
    return { refusal: { path: from, code: "protected", message: `the existing target cannot be verified: ${describe(error)}` } };
  }
  try {
    await fs.mkdir(path.dirname(to), { recursive: true });
  } catch (error) {
    return { refusal: { path: from, code: "protected", message: `the hold directory cannot be created: ${describe(error)}` } };
  }
  try {
    const realHoldDirectory = await fs.realpath(path.dirname(to));
    if (!isWithinRoot(roots.libraryRoot, realHoldDirectory)) {
      return {
        refusal: {
          path: from,
          code: "outside-library-root",
          message: `the hold path "${realHoldDirectory}" is outside the library root after resolving links`,
        },
      };
    }
  } catch (error) {
    return { refusal: { path: from, code: "protected", message: `the hold path cannot be verified: ${describe(error)}` } };
  }

  if (staged !== undefined && await verifiedFile(staged.from, staged.expectedSource) === null) {
    return replacementRefusal(staged.from, "the staged replacement changed before the old copy could be held");
  }

  // The timestamp is created before unlinking the original name. A failed
  // timestamp write leaves the original available instead of starting an
  // upgrade whose retention period we cannot prove.
  const moved = await renameNoReplace(from, to, step.expectedSource, () => stampHold(to));
  if (!moved.ok) {
    if (moved.reason === "taken") {
      return { refusal: { path: from, code: "hold-exists", message: `the hold path ${moved.message}; nothing is overwritten` } };
    }
    if (moved.reason === "cross-device") {
      return {
        refusal: {
          path: from,
          code: "cross-device-hold",
          message: `the previous copy cannot be held: ${moved.message}`,
        },
      };
    }
    if (moved.reason === "changed") return replacementRefusal(from, moved.message);
    return { refusal: { path: from, code: "protected", message: `the previous copy could not be held: ${moved.message}` } };
  }
  return { placement: { path: to, how: "move", bytes: 0, adopted: false } };
}

/** Rename the staged replacement onto the vacated library name. */
async function finalizeStep(
  step: PlanStep,
  roots: ImportPlan["roots"],
): Promise<StepOutcome> {
  const from = step.from;
  const to = step.to;
  if (from !== upgradeTemporaryFor(to)) {
    return replacementRefusal(from, "the staged path is not the replacement path for this target");
  }
  let staged: Stats;
  try {
    staged = await fs.lstat(from);
  } catch (error) {
    return { refusal: { path: from, code: "not-a-regular-file", message: `the staged replacement cannot be read: ${describe(error)}` } };
  }
  if (!staged.isFile()) {
    return { refusal: { path: from, code: "not-a-regular-file", message: "the staged replacement is not a regular file" } };
  }
  try {
    const realTargetDirectory = await fs.realpath(path.dirname(to));
    if (!isWithinRoot(roots.libraryRoot, realTargetDirectory)) {
      return {
        refusal: {
          path: from,
          code: "outside-library-root",
          message: `"${realTargetDirectory}" is outside the library root after resolving links`,
        },
      };
    }
  } catch (error) {
    return { refusal: { path: from, code: "protected", message: `the target cannot be verified: ${describe(error)}` } };
  }

  const moved = await renameNoReplace(from, to, step.expectedSource);
  if (!moved.ok) {
    if (moved.reason === "taken") {
      return {
        refusal: {
          path: from,
          code: "replacement-conflict",
          message: `the library name ${moved.message}; the staged copy is left beside it`,
        },
      };
    }
    if (moved.reason === "changed") return replacementRefusal(from, moved.message);
    if (moved.reason === "cross-device") {
      return { refusal: { path: from, code: "cross-device-hold", message: moved.message } };
    }
    return { refusal: { path: from, code: "protected", message: `the replacement could not be renamed: ${moved.message}` } };
  }
  return { placement: { path: to, how: "move", bytes: staged.size, adopted: false } };
}

interface Replacement {
  readonly stage: PlanStep | null;
  readonly hold: PlanStep;
  readonly finalize: PlanStep;
}

/** New and older plans both describe a replacement as adjacent steps on the same paths. */
function replacementAt(steps: readonly PlanStep[], index: number): Replacement | null {
  const first = steps[index];
  if (first === undefined) return null;
  const stage = first.kind === "hold" ? null : first;
  const holdIndex = stage === null ? index : index + 1;
  const hold = steps[holdIndex];
  const finalize = steps[holdIndex + 1];
  if (hold?.kind !== "hold" || finalize?.kind !== "finalize" ||
    hold.from !== finalize.to || finalize.from !== upgradeTemporaryFor(finalize.to)) return null;
  if (stage !== null &&
    (stage.to !== finalize.from || !["link", "copy", "move"].includes(stage.kind))) return null;
  return { stage, hold, finalize };
}

const replacementsInFlight = new Map<string, Promise<void>>();

async function withReplacementLock<T>(target: string, work: () => Promise<T>): Promise<T> {
  const previous = replacementsInFlight.get(target) ?? Promise.resolve();
  const result = previous.then(work);
  const done = result.then(() => undefined, () => undefined);
  replacementsInFlight.set(target, done);
  try {
    return await result;
  } finally {
    if (replacementsInFlight.get(target) === done) replacementsInFlight.delete(target);
  }
}

function replacementRefusal(path: string, message: string): StepOutcome {
  return { refusal: { path, code: "replacement-conflict", message } };
}

async function verifiedFile(file: string, expected?: FileIdentity): Promise<Stats | null> {
  const stat = await fs.lstat(file).catch(() => null);
  if (stat === null || !stat.isFile() ||
    (expected !== undefined && !isExpectedFile(stat, expected))) return null;
  return stat;
}

async function applyReplacement(
  { stage, hold, finalize }: Replacement,
  operations: PlaceOperations,
  roots: ImportPlan["roots"],
): Promise<readonly StepOutcome[]> {
  const current = await verifiedFile(hold.from, hold.expectedSource);
  if (current === null) return [replacementRefusal(hold.from, "the library file changed after planning")];
  const original = fileIdentity(current);
  const outcomes: StepOutcome[] = [];
  let expectedStage = stage === null ? finalize.expectedSource : undefined;
  if (stage !== null) {
    const outcome = await placeStep(stage, operations, roots);
    outcomes.push(outcome);
    if ("refusal" in outcome) return outcomes;
    expectedStage = outcome.identity;
  }
  if (expectedStage === undefined) {
    outcomes.push(replacementRefusal(finalize.from, "the replacement stage could not be verified; plan the import again"));
    return outcomes;
  }

  const verifiedFinalize = { ...finalize, expectedSource: expectedStage };
  const held = await holdStep({ ...hold, expectedSource: original }, roots, verifiedFinalize);
  outcomes.push(held);
  if ("refusal" in held) return outcomes;

  const result = await finalizeStep(verifiedFinalize, roots);
  if ("placement" in result) {
    outcomes.push(result);
  } else {
    // Never overwrite a new occupant. If the name is still empty, put the
    // verified original back; otherwise the held copy remains available.
    const restored = await renameNoReplace(hold.to, hold.from, original);
    if (restored.ok) {
      outcomes.pop();
      await fs.rm(holdTimestampPath(hold.to), { force: true }).catch((error: unknown) => {
        (operations.logger ?? loggerFor("import.place")).warn("a restored hold left its retention timestamp", {
          reason: describe(error),
        });
      });
    }
    outcomes.push({
      refusal: {
        ...result.refusal,
        message: result.refusal.message + (restored.ok
          ? "; the original was restored"
          : `; the original remains held at "${hold.to}"`),
      },
    });
  }
  return outcomes;
}

/**
 * Perform a plan. Every step is independent: one refusal is recorded and the
 * next file is attempted, so a side file can never abort the media file it
 * belongs to, and a caller sees every failure with its reason.
 */
export async function placeImport(
  plan: ImportPlan,
  operations: PlaceOperations = {},
): Promise<PlaceOutcome> {
  const log = operations.logger ?? loggerFor("import.place");
  const placed: PlacementResult[] = [];
  const refused: ImportRefusalReport[] = [];

  for (let index = 0; index < plan.steps.length; index += 1) {
    const step = plan.steps[index];
    if (step === undefined) continue;
    if (step.kind === "validate") continue;
    // A `refuse` step is a recorded decision, not an action.
    if (step.kind === "refuse") continue;
    const replacement = replacementAt(plan.steps, index);
    let outcomes: readonly StepOutcome[];
    if (replacement !== null) {
      outcomes = await withReplacementLock(replacement.finalize.to, () =>
        applyReplacement(replacement, operations, plan.roots));
      index += replacement.stage === null ? 1 : 2;
    } else if (step.kind === "hold") {
      // Existing low-level callers can exercise an isolated rename. A
      // planner-produced hold is not independent of its finalization.
      outcomes = [step.expectedSource === undefined
        ? await holdStep(step, plan.roots)
        : replacementRefusal(step.from, "the replacement plan has no finalization step")];
    } else if (step.kind === "finalize") {
      // A crash after a hold can be replanned as just a verified finalization.
      outcomes = [await withReplacementLock(step.to, () => finalizeStep(step, plan.roots))];
    } else {
      outcomes = [await placeStep(step, operations, plan.roots)];
    }
    for (const outcome of outcomes) {
      if ("placement" in outcome) {
        placed.push(outcome.placement);
        log.debug("file placed", {
          path: outcome.placement.path,
          how: outcome.placement.how,
          bytes: outcome.placement.bytes,
          adopted: outcome.placement.adopted === true,
        });
      } else {
        refused.push(outcome.refusal);
        // The path already travels in the result; the line only needs the code.
        log.warn("file refused", { code: outcome.refusal.code });
      }
    }
  }

  return { placed, refused };
}
