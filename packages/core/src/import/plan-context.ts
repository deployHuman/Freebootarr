/**
 * The read-only facts one import plan is decided against.
 */

import path from "node:path";

import { listMountTargets } from "../fs/roots.js";
import type { ProtectedPath } from "./guard.js";
import type { PlanOperations } from "./target.js";
import type { ImportRefusalReport, ImportRequest, PlanStep } from "./types.js";
import { realPathOfNearest } from "./plan-paths.js";

export interface PlanContext {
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

export type CandidateOutcome =
  | { readonly steps: readonly PlanStep[]; readonly sidecar: boolean }
  | { readonly refusal: ImportRefusalReport };

export async function createContext(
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
