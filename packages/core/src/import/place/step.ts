/**
 * One planned placement step: re-check the source, containment and an existing
 * target, then run the step's mechanism chain (move → link → copy).
 */

import { promises as fs, type Stats } from "node:fs";
import path from "node:path";

import { lstatOrNull } from "../../fs/lstat.js";
import { safeSameContent } from "../guard.js";
import { fileIdentity, isExpectedFile } from "../identity.js";
import { freeBytesAt, isSameInode, isWithinRoot } from "../plan.js";
import type { FileIdentity, ImportRefusal, PlacementResult, PlanStep } from "../types.js";
import { describe, refusalFor } from "./errors.js";
import { attemptCopy, attemptLink, attemptMove, linkFile } from "./transfer.js";
import type { Mechanism, PlaceOperations, RefusedStep } from "./types.js";

export async function placeStep(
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
