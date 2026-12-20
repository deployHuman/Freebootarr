/**
 * Roots and the media switch: the only place the source kind becomes a
 * settings namespace, through the descriptor's `mediaType`.
 */

import type { ArrKindDescriptor } from "../sources.js";
import { mediaEnabledKey, mediaRootKey, planRoot } from "../paths.js";
import type {
  ArrMediaTypePlanItem,
  ArrNeed,
  ArrRootPlanItem,
  ArrSkipped,
  ArrSnapshot,
} from "../types.js";
import type { ArrPlanContext } from "./context.js";

export function planRootsAndMediaTypes(
  snapshot: ArrSnapshot,
  descriptor: ArrKindDescriptor,
  context: ArrPlanContext,
  roots: ArrRootPlanItem[],
  mediaTypes: ArrMediaTypePlanItem[],
  needs: ArrNeed[],
  skipped: ArrSkipped[],
): void {
  if (descriptor.mediaType === null) return;
  const include = context.choices.include;
  const fsCandidates = context.fsCandidates;
  const mediaType = descriptor.mediaType;
  if (include.roots) {
    const rootKey = mediaRootKey(mediaType);
    const current = context.currentRoots[mediaType] ?? "";
    const first = snapshot.rootFolders[0];
    if (first === undefined) {
      skipped.push({
        what: `root folders`,
        from: descriptor.label,
        why: "the old app reports no root folders, so there is no library path to import",
      });
    } else {
      const planned = planRoot(
        rootKey,
        mediaType,
        first.path,
        current,
        fsCandidates,
        context.choices.rootChoices[rootKey],
      );
      roots.push(planned);
      if (planned.to.length === 0) {
        needs.push({
          what: `${descriptor.label}'s ${first.path} needs a folder here`,
          itemKey: rootKey,
          field: null,
          kind: "root",
        });
      }
      for (const extra of snapshot.rootFolders.slice(1)) {
        skipped.push({
          what: `${extra.path}`,
          from: descriptor.label,
          why: "Freebootarr has one library root per media type; choose it in the Folders step if it is the right one",
        });
      }
    }
  }
  if (include.mediaTypes) {
    const key = mediaEnabledKey(mediaType);
    const current = context.currentMediaEnabled[mediaType] === true;
    mediaTypes.push({
      key,
      mediaType,
      value: true,
      current,
      action: current ? "keep" : "set",
    });
  }
}
