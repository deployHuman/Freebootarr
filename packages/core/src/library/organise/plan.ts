import { promises as fs, type Stats } from "node:fs";
import path from "node:path";

import { isWithinRoot } from "../../import/guard.js";
import { realPathOfNearest } from "../../import/plan.js";
import { lstatOrNullQuiet } from "../../fs/lstat.js";
import { describeFsPath } from "../../fs/roots.js";
import type { Settings } from "../../settings/specs.js";
import { identityMatches } from "../file-identity.js";
import { rootFor } from "../roots.js";
import type { LibraryScan, LibraryScanItem } from "../scan-types.js";
import { renderTemplate, templateFor } from "../template.js";
import { uniqueHoldPath } from "./fs.js";
import { refusal } from "./shared.js";
import { ORGANISE_STEP_OUTCOME } from "./types.js";
import type { OrganiseRefusal, OrganiseRequest, OrganiseStep } from "./types.js";

export interface PlannedItem {
  readonly item: LibraryScanItem;
  readonly stat: Stats;
  readonly root: string;
  readonly target: string;
  readonly template: string;
  readonly hold: string | null;
  readonly skip: string | null;
}

export async function planItem(
  scan: LibraryScan,
  item: LibraryScanItem,
  request: OrganiseRequest,
  settings: Settings,
): Promise<PlannedItem | OrganiseRefusal> {
  if (item.confidence !== "confirmed") {
    return refusal(
      item.id,
      item.path,
      "not-confirmed",
      `organise needs a confirmed match; this item is ${item.confidence}`,
    );
  }
  if (item.subject === null) {
    return refusal(item.id, item.path, "no-subject", "the item has no matched subject");
  }
  const root = rootFor(scan, item);
  if (root === null) {
    return refusal(item.id, item.path, "outside-root", "the item is outside every root this scan walked");
  }

  const stat = await lstatOrNullQuiet(item.path);
  if (stat === null || !identityMatches(stat, item.identity)) {
    return refusal(
      item.id,
      item.path,
      "changed-since-scan",
      "the file changed after the scan; rescan before organising it",
    );
  }
  const real = await fs.realpath(item.path).catch(() => null);
  if (real === null || !isWithinRoot(root.realPath, real)) {
    return refusal(item.id, item.path, "outside-root", "the file now resolves outside its root");
  }
  const template = templateFor(settings, item.mediaType, item.facts.template, request.template);
  const rendered = renderTemplate(template, item.facts.template);
  if (!rendered.ok) {
    return refusal(item.id, item.path, "template-invalid", rendered.error.message);
  }
  const target = path.join(root.realPath, ...rendered.relativePath.split("/"));
  if (!isWithinRoot(root.realPath, target)) {
    return refusal(item.id, item.path, "outside-root", `the template target "${target}" leaves the root`);
  }
  const targetParent = await realPathOfNearest(path.dirname(target));
  if (!isWithinRoot(root.realPath, targetParent)) {
    return refusal(
      item.id,
      item.path,
      "outside-root",
      `the target's directory resolves outside ${root.realPath}`,
    );
  }
  if (target === item.path) {
    return {
      item,
      stat,
      root: root.realPath,
      target,
      template,
      hold: null,
      skip: "already at the template path",
    };
  }

  const targetStat = await lstatOrNullQuiet(target);
  if (targetStat === null) {
    return { item, stat, root: root.realPath, target, template, hold: null, skip: null };
  }
  if (targetStat.isDirectory()) {
    return refusal(item.id, item.path, "target-is-directory", `"${target}" is a directory`);
  }
  if (targetStat.dev === stat.dev && targetStat.ino === stat.ino) {
    return {
      item,
      stat,
      root: root.realPath,
      target,
      template,
      hold: null,
      skip: "the target is the same file under another name",
    };
  }
  const hold = await uniqueHoldPath(root.realPath, target, targetStat);
  return { item, stat, root: root.realPath, target, template, hold, skip: null };
}

export function stepsFor(planned: PlannedItem): OrganiseStep[] {
  const steps: OrganiseStep[] = [];
  if (planned.hold !== null) {
    steps.push({
      itemId: planned.item.id,
      kind: "hold",
      from: planned.target,
      to: planned.hold,
      template: planned.template,
      reason: "the target already exists; it will be held, not overwritten",
      outcome: ORGANISE_STEP_OUTCOME.planned,
      mechanism: null,
    });
  }
  steps.push({
    itemId: planned.item.id,
    kind: planned.skip === null ? "move" : "skip",
    from: planned.item.path,
    to: planned.target,
    template: planned.template,
    reason: planned.skip ?? "move to the template path",
    outcome:
      planned.skip === null ? ORGANISE_STEP_OUTCOME.planned : ORGANISE_STEP_OUTCOME.skipped,
    mechanism: null,
  });
  return steps;
}

/**
 * Which of the roots holding these items this process cannot write.
 *
 * Organise moves files, so a library mounted read-only is refused before a plan
 * is offered rather than after a move has failed: `move-failed` on the first
 * file says "permission denied" and nothing about the fix. Scanning, adopting
 * and every preview work on a read-only library, so this is not a fault — it is
 * the one thing a person has to change before the library can be tidied, and
 * the refusal says which.
 *
 * Scoped to the **items asked for**, not to every root the scan walked. A scan
 * covering a read-only music share and a writable film share used to refuse the
 * films too, and an apply then moved nothing at all while reporting success —
 * the refusal was true of a folder none of the selected files were in.
 */
export async function unwritableRoots(
  scan: LibraryScan,
  items: readonly LibraryScanItem[],
): Promise<string[]> {
  const inPlay = new Set<string>();
  for (const item of items) {
    const root = rootFor(scan, item);
    if (root !== null && root.realPath.length > 0) inPlay.add(root.realPath);
  }
  const refused: string[] = [];
  for (const root of inPlay) {
    const facts = await describeFsPath(root);
    if (facts.exists && facts.directory && !facts.writable) refused.push(root);
  }
  return refused;
}
