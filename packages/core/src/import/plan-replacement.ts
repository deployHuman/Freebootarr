/**
 * Planning a replacement over an occupied target.
 *
 * A replacement is a plan, not a refusal. An occupied target whose content
 * differs is handed to `decideUpgrade`; only a strictly better candidate is
 * allowed to proceed, and the plan then has three ordered steps: stage the new
 * file beside the target under a dot-prefixed name, rename the copy in place
 * to its derived hold path, and rename the staged file onto the target name.
 * Every step is a placement or a rename: no delete path exists, and if a
 * same-filesystem hold cannot be guaranteed it refuses rather than fall back to
 * copy-then-delete. After any step at least one complete copy exists.
 */

import { promises as fs, type Stats } from "node:fs";

import { decideUpgrade, type UpgradeDecision } from "../decide/upgrade.js";
import { OUTCOME } from "../domain.js";
import { isMissing, messageOf } from "../errors.js";
import { mountOf } from "../fs/roots.js";
import {
  isSameInode,
  isWithinRoot,
  refusal,
  safeSameContent,
} from "./guard.js";
import {
  deviceOfPath,
  holdDirectoryFor,
  holdPathFor,
  upgradeTemporaryFor,
} from "./target.js";
import { fileIdentity } from "./identity.js";
import type { ImportCandidate, PlanStep, StepKind } from "./types.js";
import type { CandidateOutcome, PlanContext } from "./plan-context.js";
import { nearestExisting, realPathOfNearest } from "./plan-paths.js";

export interface ExistingTargetPlanInput {
  readonly context: PlanContext;
  readonly candidate: ImportCandidate;
  readonly readPath: string;
  readonly sourceStat: Stats;
  readonly target: string;
  readonly existing: Stats;
  readonly destinationMount: string;
  readonly kind: StepKind;
  readonly sidecar: boolean;
  readonly claim: string;
}

export async function planExistingTarget(input: ExistingTargetPlanInput): Promise<CandidateOutcome> {
  const {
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
  } = input;
  const { request } = context;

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
