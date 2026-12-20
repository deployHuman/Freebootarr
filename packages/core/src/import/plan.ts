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

import { isMissing, messageOf } from "../errors.js";
import { readOnlySentence } from "../fs/identity.js";
import { describeFsPath, mountOf } from "../fs/roots.js";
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
} from "./guard.js";
import {
  heldCopiesOf,
  holdDirectoryFor,
  upgradeTemporaryFor,
  type PlanOperations,
} from "./target.js";
import type {
  ImportCandidate,
  ImportPlan,
  ImportRequest,
  PlanStep,
  StepKind,
} from "./types.js";
import { createContext, type CandidateOutcome, type PlanContext } from "./plan-context.js";
import { nearestExisting, readDirectory, realPathOfNearest } from "./plan-paths.js";
import { planExistingTarget } from "./plan-replacement.js";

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
export { realPathOfNearest } from "./plan-paths.js";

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
    return planExistingTarget({
      context,
      candidate,
      readPath,
      sourceStat,
      target,
      existing,
      destinationMount,
      kind,
      sidecar,
      claim,
    });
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
