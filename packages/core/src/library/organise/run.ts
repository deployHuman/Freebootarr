import { randomUUID } from "node:crypto";

import { describeFsPath } from "../../fs/roots.js";
import { readOnlySentence } from "../../fs/identity.js";
import { assessBulk } from "../../import/bulk.js";
import { mapBounded } from "../../concurrency.js";
import { loggerFor } from "../../logs/root.js";
import { effectiveSettings } from "../../settings.js";
import { getLibraryScan, scanItemsById } from "../scan.js";
import { SCAN_STATE } from "../scan-types.js";
import { applyPlannedItem } from "./apply.js";
import { planItem, stepsFor, unwritableRoots, type PlannedItem } from "./plan.js";
import { reconcilePlannedMoves } from "./reconcile.js";
import { atOf, refusal, stepCounts } from "./shared.js";
import {
  OrganiseRequestError,
  type OrganiseOptions,
  type OrganisePlan,
  type OrganiseRefusal,
  type OrganiseRequest,
  type OrganiseStep,
} from "./types.js";

export async function organiseLibraryItems(
  request: OrganiseRequest,
  options: OrganiseOptions = {},
): Promise<OrganisePlan> {
  if (typeof request !== "object" || request === null) {
    throw new OrganiseRequestError("an organise request must be an object");
  }
  if (typeof request.scanId !== "string" || request.scanId.length === 0) {
    throw new OrganiseRequestError("scanId is required");
  }
  const rawItems: unknown = request.items;
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new OrganiseRequestError("items must be a non-empty array of scan item ids");
  }
  const ids = [...new Set(request.items)];
  for (const id of ids) {
    if (!Number.isInteger(id) || id < 1) {
      throw new OrganiseRequestError("every item id must be a positive integer");
    }
  }
  const scan = getLibraryScan(request.scanId);
  if (scan === null) throw new OrganiseRequestError(`no scan ${request.scanId}`);
  if (scan.state === SCAN_STATE.running) {
    throw new OrganiseRequestError("the scan is still running; organise after it finishes");
  }
  const settings = options.settings ?? effectiveSettings();
  const stored = scanItemsById(scan.id, ids);

  // A dry run still answers, because the plan is what tells somebody how much
  // tidying there is; what it cannot do is claim the moves are ready. The check
  // is scoped to the roots these items actually live in, so a read-only share
  // the selection does not touch cannot block it.
  const readOnly = await unwritableRoots(scan, stored);
  const readOnlyRoot = readOnly[0];
  const readOnlyRefusal =
    readOnlyRoot === undefined
      ? null
      : refusal(
          null,
          readOnlyRoot,
          "library-read-only",
          readOnlySentence(await describeFsPath(readOnlyRoot)) +
            (readOnly.length > 1 ? ` (${readOnly.length} roots are read-only.)` : ""),
        );

  const byId = new Map(stored.map((item) => [item.id, item]));
  const refusals: OrganiseRefusal[] = [];
  const planned: PlannedItem[] = [];
  const steps: OrganiseStep[] = [];
  const templates = new Set<string>();

  // Two filesystem calls per item, and a real collection is tens of thousands
  // of them: planning a whole library one file at a time took the same share
  // and the same hours a scan does, inside a request. Bounded the same way the
  // scan bounds its reads, so a plan for a library is minutes rather than
  // hours, and the order of `steps` is still the order of `ids`.
  const results = await mapBounded(ids, settings.library.read_concurrency, async (id) => {
    const item = byId.get(id);
    if (item === undefined) {
      return refusal(id, "", "item-not-in-scan", `scan ${scan.id} has no item ${id}`);
    }
    return planItem(scan, item, request, settings);
  });
  // Two selected files can render to the same target path (duplicate copies of
  // one track in different folders). The second move would fail mid-apply with
  // `target-exists`, leaving a preview that promised moves the run refused, so
  // the collision is refused at planning time instead.
  const claimedTargets = new Map<string, number>();
  for (const result of results) {
    if ("code" in result) {
      refusals.push(result);
      continue;
    }
    if (result.skip === null) {
      const first = claimedTargets.get(result.target);
      if (first !== undefined) {
        refusals.push(
          refusal(
            result.item.id,
            result.item.path,
            "duplicate-target",
            `another selected file (item ${first}) is already planned for "${result.target}"; nothing is moved for this file`,
          ),
        );
        continue;
      }
      claimedTargets.set(result.target, result.item.id);
    }
    planned.push(result);
    steps.push(...stepsFor(result));
    templates.add(result.template);
  }

  const moveTargets = steps.filter((step) => step.kind === "move").map((step) => step.to);
  const bulk = await assessBulk(moveTargets, {
    ...(request.allowBulk === undefined ? {} : { allowBulk: request.allowBulk }),
  });
  if (bulk.refused) {
    refusals.push(
      refusal(
        null,
        "",
        "bulk-guard",
        `${bulk.targets} targets in one apply, past the limit of ${bulk.targetLimit}` +
          (bulk.overShare && bulk.largestShareDirectory !== null
            ? `; ${Math.round(bulk.largestShare * 100)}% of ${bulk.largestShareDirectory}`
            : "") +
          ". Nothing is moved until the override is explicit.",
      ),
    );
    steps.length = 0;
  }

  const dryRun = request.dryRun !== false;
  if (readOnlyRefusal !== null) {
    refusals.push(readOnlyRefusal);
    // A preview is still worth showing: it is the measure of the tidying, and
    // the refusal rides beside it. An apply has nothing to do, because every
    // one of those moves would fail on the first file.
    if (!dryRun) steps.length = 0;
  }
  const at = atOf(options);
  const log = options.logger ?? ((message, context) => loggerFor("library").info(message, context ?? {}));
  let runId: string | null = null;

  if (!dryRun && steps.length > 0) {
    await reconcilePlannedMoves();
    runId = randomUUID();
    const applied: OrganiseStep[] = [];
    const refusalsByItem = new Map<number, OrganiseRefusal[]>();
    for (const item of planned) {
      const itemSteps = steps.filter((step) => step.itemId === item.item.id);
      if (itemSteps.length === 0) continue;
      const outcome = await applyPlannedItem(runId, item, itemSteps, at, log);
      applied.push(...itemSteps);
      if (outcome.refusals.length > 0) refusalsByItem.set(item.item.id, outcome.refusals);
    }
    refusals.push(...[...refusalsByItem.values()].flat());
    steps.length = 0;
    steps.push(...applied);
  }

  return {
    scanId: scan.id,
    dryRun,
    steps,
    refusals,
    bulk,
    runId,
    counts: stepCounts(steps, refusals),
    templates: [...templates],
  };
}
