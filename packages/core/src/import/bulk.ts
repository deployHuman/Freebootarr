/**
 * How much of a library one apply may change before it has to ask.
 *
 * A placement is additive and cannot destroy anything on its own, but a run is
 * not one file: a wrong library root, a mis-derived target name or a replacement
 * loop turns a routine import into a rewrite of a directory. The guard is a
 * **pause**, not a policy about size — over either bound the plan keeps its
 * refusals, drops every step, and says what the numbers were. `allowBulk` is the
 * operator's explicit "yes, I meant that", and it is recorded either way so the
 * answer can never look like a smaller run than it was.
 *
 * Two bounds, because they catch different mistakes:
 *
 * - **A count** catches a plan that is too big to review. A hundred targets in
 *   one apply is past what a person checks.
 * - **A share of the destination** catches a wrong root. Ten percent of a
 *   directory is the signal that this import is touching a collection rather
 *   than adding to it, and it fires on 40 files in a 400-file archive where a
 *   count of 100 never would.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { CONFIG } from "../config/index.js";
import type { ImportPlan, PlanStep } from "./types.js";

/**
 * Below this many files a directory is not a collection, and a "10% of it" test
 * is noise: two files in an empty album folder are 100% of it and mean nothing.
 * Arithmetic about sampling, not a policy an operator tunes.
 */
const SHARE_MEANS_SOMETHING_ABOVE = 20;

/** The steps that change a library name; a hold and a staged copy do not. */
const TOUCHING_KINDS: ReadonlySet<PlanStep["kind"]> = new Set(["link", "copy", "move", "finalize", "sidecar"]);

export interface BulkReport {
  /** Distinct library targets this plan would create or replace. */
  readonly targets: number;
  readonly targetLimit: number;
  /** The worst per-directory share, as a ratio of the files there after the run. */
  readonly largestShare: number;
  readonly shareLimit: number;
  /** The directory that produced `largestShare`, for a message a person can act on. */
  readonly largestShareDirectory: string | null;
  readonly overLimit: boolean;
  readonly overShare: boolean;
  /** Steps were dropped: applying this plan moves nothing. */
  readonly refused: boolean;
  /** The operator said yes; the plan ran as written. */
  readonly overridden: boolean;
}

/** The library targets a plan would touch, deduplicated. */
export function touchedTargets(steps: readonly PlanStep[]): string[] {
  const targets = new Set<string>();
  for (const step of steps) {
    if (!TOUCHING_KINDS.has(step.kind)) continue;
    // A staged replacement is written beside the target, never onto it.
    if (step.to.endsWith(".partial")) continue;
    targets.add(step.to);
  }
  return [...targets];
}

async function countFilesIn(directory: string): Promise<number> {
  let handle: Awaited<ReturnType<typeof fs.opendir>>;
  try {
    handle = await fs.opendir(directory);
  } catch {
    // An unreadable directory is not a reason to refuse an import; it is a
    // reason the share test cannot fire, which the count test still covers.
    return 0;
  }
  let files = 0;
  try {
    // Streamed rather than readdir: a destination directory can hold far more
    // names than the directory entry array we would allocate for the count.
    for await (const entry of handle) {
      if (entry.isFile()) files += 1;
    }
  } catch {
    return 0;
  } finally {
    await handle.close().catch(() => undefined);
  }
  return files;
}

/**
 * Measure a set of targets against the two bounds.
 *
 * Shared by import and organise: both change library names in bulk, and a second
 * copy of the arithmetic is how one run's limit becomes another run's surprise.
 */
export async function assessBulk(
  targets: readonly string[],
  options: { readonly allowBulk?: boolean } = {},
): Promise<BulkReport> {
  const targetLimit = CONFIG.import.bulkTargetLimit.default;
  const shareLimit = CONFIG.import.bulkShareRatio.default;

  const byDirectory = new Map<string, number>();
  for (const target of targets) {
    const directory = path.dirname(target);
    byDirectory.set(directory, (byDirectory.get(directory) ?? 0) + 1);
  }

  let largestShare = 0;
  let largestShareDirectory: string | null = null;
  for (const [directory, count] of byDirectory) {
    const existing = await countFilesIn(directory);
    // A destination with fewer files than this is not a collection yet. A new
    // album folder holding 25 tracks is 100% of itself (`existing = 0`) and must
    // import normally; only adding to an established directory is a share test.
    if (existing < SHARE_MEANS_SOMETHING_ABOVE) continue;
    const after = existing + count;
    const share = count / after;
    if (share > largestShare) {
      largestShare = share;
      largestShareDirectory = directory;
    }
  }

  const overLimit = targets.length > targetLimit;
  const overShare = largestShare > shareLimit;
  const overridden = options.allowBulk === true;
  const refused = (overLimit || overShare) && !overridden;

  return {
    targets: targets.length,
    targetLimit,
    largestShare,
    shareLimit,
    largestShareDirectory,
    overLimit,
    overShare,
    refused,
    overridden,
  };
}

function bulkMessage(report: BulkReport): string {
  const reasons: string[] = [];
  if (report.overLimit) {
    reasons.push(
      `${report.targets} targets in one apply, past the limit of ${report.targetLimit}`,
    );
  }
  if (report.overShare && report.largestShareDirectory !== null) {
    reasons.push(
      `${Math.round(report.largestShare * 100)}% of the files in "${report.largestShareDirectory}" ` +
        `(past ${Math.round(report.shareLimit * 100)}%)`,
    );
  }
  return reasons.join("; ");
}

/**
 * Assess a plan and, when it is over a bound and not overridden, empty it.
 *
 * The refusals are kept: a plan that is refused wholesale still reports why each
 * file was or was not going to be placed, and the guard's own message says the
 * counts. An empty `steps` array is what makes `apply` a no-op — a caller cannot
 * forget to check a flag.
 */
export async function applyBulkGuard(
  plan: ImportPlan,
  options: { readonly allowBulk?: boolean } = {},
): Promise<ImportPlan> {
  const report = await assessBulk(touchedTargets(plan.steps), options);
  if (!report.refused) return { ...plan, bulk: report };

  const reasons = bulkMessage(report);
  return {
    ...plan,
    steps: [],
    refusals: [
      {
        path: plan.roots.libraryRoot,
        code: "bulk-guard",
        message:
          `nothing was planned: ${reasons}. ` +
          "Re-run with the bulk override if that is what you meant — nothing is moved until then.",
      },
      ...plan.refusals,
    ],
    bulk: report,
  };
}
