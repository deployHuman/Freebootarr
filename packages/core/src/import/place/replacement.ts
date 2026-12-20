/**
 * Replacement: stage the new file, hold the existing copy, and finalise the new
 * name only after the preceding steps are verified. A failed finalise puts the
 * verified original back when the name is still empty.
 */

import { randomUUID } from "node:crypto";
import { promises as fs, type Stats } from "node:fs";
import path from "node:path";

import { loggerFor } from "../../logs/root.js";
import { fileIdentity, isExpectedFile } from "../identity.js";
import { isWithinRoot } from "../plan.js";
import { holdDirectoryFor, holdTimestampPath, upgradeTemporaryFor } from "../target.js";
import type { FileIdentity, ImportPlan, PlanStep } from "../types.js";
import { describe } from "./errors.js";
import { renameNoReplace } from "./rename.js";
import { placeStep } from "./step.js";
import type { PlaceOperations, Replacement, StepOutcome } from "./types.js";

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
export async function holdStep(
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
export async function finalizeStep(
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

/** New and older plans both describe a replacement as adjacent steps on the same paths. */
export function replacementAt(steps: readonly PlanStep[], index: number): Replacement | null {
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

export async function withReplacementLock<T>(target: string, work: () => Promise<T>): Promise<T> {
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

export function replacementRefusal(path: string, message: string): StepOutcome {
  return { refusal: { path, code: "replacement-conflict", message } };
}

async function verifiedFile(file: string, expected?: FileIdentity): Promise<Stats | null> {
  const stat = await fs.lstat(file).catch(() => null);
  if (stat === null || !stat.isFile() ||
    (expected !== undefined && !isExpectedFile(stat, expected))) return null;
  return stat;
}

export async function applyReplacement(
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
