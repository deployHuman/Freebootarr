/**
 * Planning: one read-only pass that decides every placement.
 *
 * A plan is produced without writing anything and without consulting `mode`,
 * so a dry run and an apply see the same steps for the same filesystem state.
 * Everything that can be decided from a stat, a directory listing or a full
 * read is decided here. Everything that depends on the act of placing — a link
 * the filesystem rejects, a name that appears between plan and place — is left
 * to placement and reported there.
 *
 * Names come from a download client and are untrusted. Each path component is
 * judged by `isSafePathSegment` — the one component rule — after the name is
 * split on both separators, then the name is resolved against the download
 * root and followed through links, because a check on the string alone is
 * defeated by `ln -s /etc downloads/etc`. The same applies to the target: every
 * component is judged, the logical path must stay under the library root and
 * the path after links resolve must too.
 *
 * Three refusals are decided across the whole request rather than from one
 * file, because none of them is visible in a single name: a sample or trailer
 * (a token in the stem, or a size that is a fraction of a sibling feature), a
 * set that cannot be proven complete (a stated disc/part ordinal with no
 * sibling part, or a size well under the approving decision's release), and a
 * file that is a different release than the approved subject. They read the
 * request, not the filesystem: no arm deletes or moves a source, and this
 * module has no delete path.
 *
 * A replacement is a plan, not a refusal. An occupied target whose content
 * differs is handed to `decideUpgrade`; only a strictly better candidate is
 * allowed to proceed, and the plan then has three ordered steps: stage the new
 * file beside the target under a dot-prefixed name, rename the copy in place
 * to its derived hold path, and rename the staged file onto the target name.
 * Every step is a placement or a rename: this module has no delete path, and
 * if a same-filesystem hold cannot be guaranteed it refuses rather than fall
 * back to copy-then-delete. After any step at least one complete copy exists.
 */

import { promises as fs, type Stats } from "node:fs";
import path from "node:path";

import { decideUpgrade, type UpgradeDecision } from "../decide/upgrade.js";
import { OUTCOME } from "../domain.js";
import { isMissing, messageOf } from "../errors.js";
import { readOnlySentence } from "../fs/identity.js";
import { describeFsPath, listMountTargets, mountOf } from "../fs/roots.js";
import { applyBulkGuard } from "./bulk.js";
import { fileIdentity } from "./identity.js";
import {
  ALLOWED,
  SIDECARS,
  checkReportedName,
  checkTargetName,
  fileSetFacts,
  fileSetRefusal,
  freeBytesAt,
  isSameInode,
  isWithinRoot,
  refusal,
  safeSameContent,
  type FileSetFacts,
  type ProtectedPath,
} from "./guard.js";
import {
  deviceOfPath,
  heldCopiesOf,
  holdDirectoryFor,
  holdPathFor,
  upgradeTemporaryFor,
  type PlanOperations,
} from "./target.js";
import type {
  ImportCandidate,
  ImportPlan,
  ImportRefusalReport,
  ImportRequest,
  PlanStep,
  StepKind,
} from "./types.js";

// These moved to guard.ts and target.ts; they stay re-exported here so every
// existing importer — place.ts, held.ts and the import barrel — is unchanged.
export {
  MEDIA_EXTENSIONS,
  SIDECAR_EXTENSIONS,
  freeBytesAt,
  isSameInode,
  isWithinRoot,
  sameContent,
} from "./guard.js";
export {
  HOLD_DIRECTORY,
  holdDirectoryFor,
  holdPathFor,
  upgradeTemporaryFor,
  type PlanOperations,
} from "./target.js";

/**
 * The real path of the deepest existing ancestor plus the missing tail, so a
 * target that does not exist yet can still be checked against a symlinked root.
 */
export async function realPathOfNearest(input: string): Promise<string> {
  let current = path.resolve(input);
  const tail: string[] = [];
  for (;;) {
    try {
      const real = await fs.realpath(current);
      return path.join(real, ...tail.slice().reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.join(current, ...tail.slice().reverse());
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

async function nearestExisting(input: string): Promise<string | null> {
  let current = path.resolve(input);
  for (;;) {
    try {
      await fs.stat(current);
      return current;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  }
}

async function readDirectory(directory: string): Promise<string[] | null> {
  try {
    return await fs.readdir(directory);
  } catch {
    // A directory that does not exist yet has no siblings to collide with.
    return null;
  }
}

interface PlanContext {
  readonly request: ImportRequest;
  readonly operations: PlanOperations;
  readonly downloadRoot: string;
  readonly realDownloadRoot: string;
  readonly libraryRoot: string;
  readonly realLibraryRoot: string;
  readonly protectedPaths: readonly ProtectedPath[];
  /** Lowercased target → candidate that claimed it, so two names cannot land in one place. */
  readonly claims: Map<string, string>;
  /** Read once: a link or rename between two of these fails even on one device. */
  readonly mountTargets: readonly string[];
}

type CandidateOutcome =
  | { readonly steps: readonly PlanStep[]; readonly sidecar: boolean }
  | { readonly refusal: ImportRefusalReport };

async function createContext(
  request: ImportRequest,
  operations: PlanOperations,
): Promise<PlanContext> {
  const downloadRoot = path.resolve(request.downloadRoot);
  const libraryRoot = path.resolve(request.libraryRoot);
  const protectedPaths = await Promise.all(
    (request.protectPaths ?? []).map(async (entry) => ({
      literal: path.resolve(entry),
      real: await realPathOfNearest(entry),
    })),
  );
  return {
    request,
    operations,
    downloadRoot,
    realDownloadRoot: await realPathOfNearest(downloadRoot),
    libraryRoot,
    realLibraryRoot: await realPathOfNearest(libraryRoot),
    protectedPaths,
    claims: new Map(),
    mountTargets: await (operations.mountTargets ?? listMountTargets)(),
  };
}

async function planCandidate(
  context: PlanContext,
  candidate: ImportCandidate,
  facts: FileSetFacts,
): Promise<CandidateOutcome> {
  const { request, downloadRoot } = context;

  const nameProblem = checkReportedName(candidate.relativeName);
  if (nameProblem !== null) return refusal(candidate, nameProblem.code, nameProblem.message);

  // The client supplies a name and a path. If they disagree, one of them is not
  // what the caller thinks it is; resolving the name against the root is the
  // only way to know the file the client actually meant.
  const sourcePath = path.resolve(downloadRoot, candidate.relativeName);
  if (sourcePath !== path.resolve(candidate.sourcePath)) {
    return refusal(
      candidate,
      "outside-download-root",
      `the reported path "${candidate.sourcePath}" is not "${candidate.relativeName}" inside the download root`,
    );
  }
  if (!isWithinRoot(downloadRoot, sourcePath)) {
    return refusal(
      candidate,
      "outside-download-root",
      `"${candidate.relativeName}" resolves outside the download root`,
    );
  }

  const extension = path.extname(candidate.relativeName).toLowerCase();
  if (!ALLOWED.has(extension)) {
    return refusal(
      candidate,
      "extension-not-allowed",
      `"${extension === "" ? "no extension" : extension}" is not on the import allow-list`,
    );
  }
  const sidecar = SIDECARS.has(extension);

  let sourceStat: Stats;
  try {
    sourceStat = await fs.lstat(sourcePath);
  } catch (error) {
    return refusal(candidate, "not-a-regular-file", `the source cannot be read: ${messageOf(error)}`);
  }

  // A local file shorter than the client reported is still being written.
  // Importing it would commit a truncated file that looks complete.
  if (
    candidate.sizeBytes > 0 &&
    sourceStat.isFile() &&
    sourceStat.size < candidate.sizeBytes
  ) {
    return refusal(
      candidate,
      "incomplete",
      `the local file is ${sourceStat.size} of ${candidate.sizeBytes} bytes; it is still arriving`,
    );
  }

  let followedLink = false;
  let readPath = sourcePath;
  if (sourceStat.isSymbolicLink()) {
    if (request.allowSymlinkSource !== true) {
      return refusal(
        candidate,
        "symlink-not-allowed",
        `"${candidate.relativeName}" is a symlink and following links was not enabled`,
      );
    }
    followedLink = true;
    try {
      readPath = await fs.realpath(sourcePath);
      sourceStat = await fs.stat(readPath);
    } catch (error) {
      return refusal(
        candidate,
        "not-a-regular-file",
        `the symlink target cannot be read: ${messageOf(error)}`,
      );
    }
    if (!sourceStat.isFile()) {
      return refusal(
        candidate,
        "not-a-regular-file",
        `"${candidate.relativeName}" does not point at a regular file`,
      );
    }
    if (path.extname(readPath).toLowerCase() !== extension) {
      return refusal(
        candidate,
        "extension-not-allowed",
        `the symlink target "${readPath}" does not share the reported extension "${extension}"`,
      );
    }
    if (isWithinRoot(context.realLibraryRoot, readPath)) {
      return refusal(
        candidate,
        "outside-library-root",
        `the symlink target "${readPath}" is inside the library`,
      );
    }
    // Following a link is allowed; following it out of the download tree is
    // not. Without this, a symlink planted beside the download exposes any
    // media file the service can read, and the library copy is a hardlink to it.
    if (!isWithinRoot(context.realDownloadRoot, readPath)) {
      return refusal(
        candidate,
        "outside-download-root",
        `the symlink target "${readPath}" is outside the download root`,
      );
    }
  } else if (!sourceStat.isFile()) {
    return refusal(candidate, "not-a-regular-file", "the source is not a regular file");
  }

  // A directory on the way in can itself be a link out of the root.
  const realParent = await realPathOfNearest(path.dirname(sourcePath));
  if (!isWithinRoot(context.realDownloadRoot, realParent)) {
    return refusal(
      candidate,
      "outside-download-root",
      `a directory on the way to "${candidate.relativeName}" resolves outside the download root`,
    );
  }

  const targetName = request.targetPath(candidate.relativeName);
  const targetProblem = checkTargetName(targetName);
  if (targetProblem !== null) return refusal(candidate, targetProblem.code, targetProblem.message);

  const logicalTarget = path.resolve(context.libraryRoot, targetName);
  if (!isWithinRoot(context.libraryRoot, logicalTarget)) {
    return refusal(
      candidate,
      "outside-library-root",
      `"${targetName}" resolves outside the library root`,
    );
  }
  const realTargetDirectory = await realPathOfNearest(path.dirname(logicalTarget));
  if (!isWithinRoot(context.realLibraryRoot, realTargetDirectory)) {
    return refusal(
      candidate,
      "outside-library-root",
      `"${targetName}" resolves outside the library root through a link`,
    );
  }
  const target = path.join(realTargetDirectory, path.basename(logicalTarget));

  const protectedBy = context.protectedPaths.find(
    (entry) => isWithinRoot(entry.literal, logicalTarget) || isWithinRoot(entry.real, target),
  );
  if (protectedBy !== undefined) {
    return refusal(
      candidate,
      "protected",
      `"${target}" is inside the protected path "${protectedBy.literal}"`,
    );
  }

  // The request-wide judgement: this file against its siblings and against the
  // subject the decision approved. It comes after the source and target are
  // known good, so a containment problem is reported as itself, and before any
  // placement decision, so a sample never reaches `target-exists` or a hold.
  const setProblem = fileSetRefusal(candidate, facts, request.subject);
  if (setProblem !== null) return { refusal: setProblem };

  let existing: Stats | null = null;
  try {
    existing = await fs.lstat(target);
  } catch (error) {
    if (!isMissing(error)) {
      return refusal(candidate, "protected", `the target cannot be inspected: ${messageOf(error)}`);
    }
  }

  let adoption: "inode" | "bytes" | null = null;
  let staged: { path: string; stat: Stats } | null = null;
  let heldNote = "";
  if (existing !== null) {
    if (existing.isDirectory()) {
      return refusal(candidate, "target-is-directory", `"${target}" is a directory`);
    }
    if (!existing.isFile()) {
      return refusal(
        candidate,
        "target-exists",
        `"${target}" exists and is not a regular file`,
      );
    }
    if (isSameInode(sourceStat, existing)) {
      adoption = "inode";
    } else if (existing.size === sourceStat.size && (await safeSameContent(readPath, target))) {
      adoption = "bytes";
    }
  } else {
    // Two names that fold to one on a case-insensitive mount are one entry, so
    // the second must not be placed even on a case-sensitive host.
    const base = path.basename(target);
    const siblings = await readDirectory(realTargetDirectory);
    const folded = siblings?.find(
      (entry) => entry !== base && entry.toLowerCase() === base.toLowerCase(),
    );
    if (folded !== undefined) {
      return refusal(
        candidate,
        "case-collision",
        `"${folded}" already occupies "${base}" in "${realTargetDirectory}" when case is folded`,
      );
    }
    // A replacement stopped between its hold and its final rename leaves the
    // new file complete at the derived staged name. Finishing it is the only
    // way to keep that copy; re-placing would abandon it, and a move would
    // have removed the source that could produce it again.
    const temporary = upgradeTemporaryFor(target);
    let temporaryStat: Stats | null = null;
    try {
      temporaryStat = await fs.lstat(temporary);
    } catch (error) {
      if (!isMissing(error)) {
        return refusal(
          candidate,
          "protected",
          `the staged replacement cannot be inspected: ${messageOf(error)}`,
        );
      }
    }
    if (temporaryStat !== null) {
      if (!temporaryStat.isFile()) {
        return refusal(
          candidate,
          "replacement-conflict",
          `"${temporary}" exists and is not a regular file; a staged replacement is never overwritten`,
        );
      }
      const identical =
        isSameInode(sourceStat, temporaryStat) ||
        (temporaryStat.size === sourceStat.size &&
          (await safeSameContent(readPath, temporary)));
      if (!identical) {
        return refusal(
          candidate,
          "replacement-conflict",
          `"${temporary}" already holds different content; a staged replacement is never overwritten`,
        );
      }
      staged = { path: temporary, stat: temporaryStat };
    } else {
      const held = await heldCopiesOf(context.realLibraryRoot, target);
      const lastHeld = held[held.length - 1];
      if (lastHeld !== undefined) {
        heldNote = `; the copy this target held before is kept at "${path.join(holdDirectoryFor(context.realLibraryRoot, target), lastHeld)}"`;
      }
    }
  }

  const destinationAnchor = (await nearestExisting(realTargetDirectory)) ?? realTargetDirectory;
  let destinationStat: Stats | null = null;
  try {
    destinationStat = await fs.stat(destinationAnchor);
  } catch {
    destinationStat = null;
  }
  const sameDevice = destinationStat !== null && destinationStat.dev === sourceStat.dev;
  const sourceMount = mountOf(await realPathOfNearest(readPath), context.mountTargets);
  const destinationMount = mountOf(realTargetDirectory, context.mountTargets);
  // One device is not enough: the kernel refuses a link between two mounts of
  // it, which is what two bind mounts of one disk are.
  const linkable = sameDevice && sourceMount === destinationMount;
  const acrossMounts = sameDevice && !linkable
    ? `two mounts of one device ("${sourceMount}" and "${destinationMount}")`
    : null;
  const movable = request.allowMove === true && !followedLink;

  let kind: StepKind;
  let because: string;
  if (sidecar) {
    kind = "sidecar";
    because = linkable
      ? "a side file on one device: link if possible, copy otherwise"
      : `a side file across ${acrossMounts ?? "devices"}: copy`;
  } else if (movable && linkable) {
    kind = "move";
    because =
      "a move is allowed and both paths are on one device; the link-and-unlink rename cannot replace the target";
  } else if (linkable) {
    kind = "link";
    because = "one device: a hardlink costs no space and keeps the seeding copy intact";
  } else if (acrossMounts !== null) {
    kind = "copy";
    because =
      `${acrossMounts}: the kernel refuses a link between mounts, so the file is copied; ` +
      "mount one parent of both roots to link";
  } else {
    kind = "copy";
    because = "another device: a link cannot cross devices, so the file is copied";
  }
  if (adoption === "inode") because += "; the target is already the same inode";
  else if (adoption === "bytes") because += "; the target already holds identical bytes";
  if (followedLink) because += "; the source is a followed link, so it is never moved";

  const claim = target.toLowerCase();
  const owner = context.claims.get(claim);
  if (owner !== undefined) {
    return refusal(
      candidate,
      "case-collision",
      `"${target}" is already the target of "${owner}" in this request`,
    );
  }

  if (staged === null && (sidecar ? !linkable : kind === "copy")) {
    const free = await freeBytesAt(destinationAnchor);
    if (free !== null && free < sourceStat.size) {
      return refusal(
        candidate,
        "no-space",
        `"${destinationAnchor}" has ${free} bytes free; the copy needs ${sourceStat.size}`,
      );
    }
  }

  if (staged !== null) {
    // Only a planned step holds a name; a refusal must not block the next file.
    context.claims.set(claim, candidate.sourcePath);
    return {
      sidecar: false,
      steps: [
        {
          kind: "finalize",
          from: staged.path,
          to: target,
          expectedSource: fileIdentity(staged.stat),
          because:
            "a replacement was staged here before an earlier attempt stopped; " +
            "the new file is complete and the previous copy is held, so only the final rename is left",
        },
      ],
    };
  }

  if (existing !== null && adoption === null) {
    if (sidecar) {
      return refusal(
        candidate,
        "target-exists",
        `"${target}" exists with different content; a side file is never replaced`,
      );
    }
    const intent = candidate.replaces;
    const options = request.upgrade;
    if (intent === undefined || options === undefined) {
      return refusal(
        candidate,
        "target-exists",
        `"${target}" exists with different content; import never overwrites — ` +
          "a replacement needs the candidate's assessment and the profile's upgrade rules",
      );
    }
    if (intent.candidate.validation.outcome !== OUTCOME.approved) {
      return refusal(
        candidate,
        "target-exists",
        `"${target}" exists with different content; import never overwrites — ` +
          `the candidate is ${intent.candidate.validation.outcome}, so it cannot replace a file`,
      );
    }

    let decision: UpgradeDecision;
    try {
      decision = decideUpgrade({
        candidate: intent.candidate,
        existing: intent.existing,
        options,
      });
    } catch (error) {
      return refusal(
        candidate,
        "target-exists",
        `"${target}" exists with different content; import never overwrites — ` +
          `the replacement could not be decided: ${messageOf(error)}`,
      );
    }
    if (!decision.upgrade) {
      return refusal(
        candidate,
        "target-exists",
        `"${target}" exists with different content (${existing.size} bytes); import never overwrites — ` +
          `kept: ${decision.reason} (${decision.gate})`,
      );
    }

    const holdDirectory = holdDirectoryFor(context.realLibraryRoot, target);
    const holdPath = holdPathFor(context.realLibraryRoot, target, existing);
    // `.held` can be a link out of the library; a hold written through it would
    // be a write the containment checks never saw.
    if (!isWithinRoot(context.realLibraryRoot, await realPathOfNearest(holdDirectory))) {
      return refusal(
        candidate,
        "outside-library-root",
        `the hold path "${holdPath}" resolves outside the library root`,
      );
    }
    const holdAnchor = (await nearestExisting(holdDirectory)) ?? context.realLibraryRoot;
    if (holdAnchor === holdDirectory) {
      let holdAnchorStat: Stats;
      try {
        holdAnchorStat = await fs.stat(holdAnchor);
      } catch (error) {
        return refusal(
          candidate,
          "hold-exists",
          `the hold path "${holdDirectory}" cannot be inspected: ${messageOf(error)}`,
        );
      }
      if (!holdAnchorStat.isDirectory()) {
        return refusal(
          candidate,
          "hold-exists",
          `the hold path "${holdDirectory}" is not a directory; nothing is overwritten`,
        );
      }
    }
    const holdDevice = await (context.operations.deviceOf ?? deviceOfPath)(holdAnchor);
    if (holdDevice === null || holdDevice !== existing.dev) {
      return refusal(
        candidate,
        "cross-device-hold",
        `the copy at "${target}" (device ${existing.dev}) cannot be renamed into "${holdDirectory}" ` +
          `(device ${holdDevice === null ? "unknown" : String(holdDevice)}); ` +
          "a hold is a rename, never a copy followed by a delete",
      );
    }
    const holdMount = mountOf(await realPathOfNearest(holdDirectory), context.mountTargets);
    if (holdMount !== destinationMount) {
      return refusal(
        candidate,
        "cross-device-hold",
        `the copy at "${target}" (mount "${destinationMount}") cannot be renamed into "${holdDirectory}" ` +
          `(mount "${holdMount}"); the kernel refuses a rename between mounts, and ` +
          "a hold is a rename, never a copy followed by a delete",
      );
    }
    let held: Stats | null = null;
    try {
      held = await fs.lstat(holdPath);
    } catch (error) {
      if (!isMissing(error)) {
        return refusal(
          candidate,
          "hold-exists",
          `the hold path "${holdPath}" cannot be inspected: ${messageOf(error)}`,
        );
      }
    }
    if (held !== null) {
      return refusal(
        candidate,
        "hold-exists",
        `"${target}" already has a held copy at "${holdPath}"; a hold is never overwritten`,
      );
    }

    const temporary = upgradeTemporaryFor(target);
    // A crash after staging leaves the new file complete beside the target. An
    // identical staged copy is adopted, so the plan does not claim a copy it
    // would not perform; a different one is never silently replaced.
    let stagedStat: Stats | null = null;
    try {
      stagedStat = await fs.lstat(temporary);
    } catch (error) {
      if (!isMissing(error)) {
        return refusal(
          candidate,
          "replacement-conflict",
          `the staged replacement "${temporary}" cannot be inspected: ${messageOf(error)}`,
        );
      }
    }
    if (stagedStat !== null) {
      const identical =
        stagedStat.isFile() &&
        (isSameInode(sourceStat, stagedStat) ||
          (stagedStat.size === sourceStat.size &&
            (await safeSameContent(readPath, temporary))));
      if (!identical) {
        return refusal(
          candidate,
          "replacement-conflict",
          `"${temporary}" already holds different content; a staged replacement is never overwritten`,
        );
      }
    }

    const decided = `upgrading (${decision.because}) over "${target}" (${existing.size} bytes)`;
    context.claims.set(claim, candidate.sourcePath);
    const stageStep: PlanStep | null = stagedStat !== null
      ? null
      : {
          kind,
          from: readPath,
          to: temporary,
          expectedSource: fileIdentity(sourceStat),
          because:
            `${decided}; the new file is staged beside the target first, ` +
            "so the copy in place stays complete while it is written",
        };
    return {
      sidecar: false,
      steps: [
        ...(stageStep === null ? [] : [stageStep]),
        {
          kind: "hold",
          from: target,
          to: holdPath,
          expectedSource: fileIdentity(existing),
          because:
            `${decided}; the copy in place moves to its hold by rename, never a delete, ` +
            "so a stop after this step still has a complete copy",
        },
        {
          kind: "finalize",
          from: temporary,
          to: target,
          ...(stagedStat === null ? {} : { expectedSource: fileIdentity(stagedStat) }),
          because: `${decided}; the staged file takes the target name, and the previous copy stays at "${holdPath}"`,
        },
      ],
    };
  }

  // Only a planned step holds a name; a refusal must not block the next file.
  context.claims.set(claim, candidate.sourcePath);
  return {
    sidecar,
    steps: [{
      kind,
      from: readPath,
      to: target,
      because: because + heldNote,
      expectedSource: fileIdentity(sourceStat),
    }],
  };
}

/**
 * Decide every placement without touching the filesystem. Read-only by
 * construction: this function only stats, reads directories and reads bytes.
 */
export async function planImport(
  request: ImportRequest,
  operations: PlanOperations = {},
): Promise<ImportPlan> {
  const context = await createContext(request, operations);
  // A read-only library root makes every placement refuse; say so once for the
  // whole request before per-file work, and name the fix on the refusal.
  const rootFacts = await (operations.rootFacts ?? describeFsPath)(context.realLibraryRoot);
  if (rootFacts.exists && rootFacts.directory && !rootFacts.writable) {
    const plan: ImportPlan = {
      steps: [],
      refusals: [
        {
          path: context.realLibraryRoot,
          code: "library-read-only",
          message:
            `${readOnlySentence(rootFacts)}. Nothing was planned; make the library ` +
            "root writable and plan again.",
        },
      ],
      roots: { downloadRoot: context.realDownloadRoot, libraryRoot: context.realLibraryRoot },
    };
    return applyBulkGuard(plan, { allowBulk: request.allowBulk === true });
  }
  // One request-wide read before any per-file decision: a sample is only
  // recognisable beside the feature, and a part only against its siblings.
  const facts = await fileSetFacts(request, context.libraryRoot);
  const outcomes: CandidateOutcome[] = [];
  for (const [index, candidate] of request.files.entries()) {
    outcomes.push(await planCandidate(context, candidate, facts[index] as FileSetFacts));
  }

  // Media first, side files after, so a side file follows the file it belongs
  // to even when the client lists it first.
  const steps: PlanStep[] = [];
  for (const wantSidecar of [false, true]) {
    for (const outcome of outcomes) {
      if ("steps" in outcome && outcome.sidecar === wantSidecar) steps.push(...outcome.steps);
    }
  }

  const refusals = outcomes.flatMap((outcome) =>
    "refusal" in outcome ? [outcome.refusal] : [],
  );

  // Place() re-checks containment against these, because a plan may be applied
  // minutes later and the tree is writable by the download client in between.
  const plan: ImportPlan = {
    steps,
    refusals,
    roots: { downloadRoot: context.realDownloadRoot, libraryRoot: context.realLibraryRoot },
  };
  // Last, and on the whole plan: how much of the library one apply would change.
  // Over a bound the guard empties `steps`, so an apply moves nothing until the
  // operator says the numbers are what they meant.
  return applyBulkGuard(plan, { allowBulk: request.allowBulk === true });
}
