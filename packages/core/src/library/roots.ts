/**
 * Which root a scanned item came from.
 *
 * A scan can walk several roots of the same media type, and nested roots are
 * legal. The longest real path wins so a file is attributed to the closest
 * root, not whichever root happened to be listed first.
 */

import { isWithinRoot } from "../import/guard.js";
import type { LibraryScan, LibraryScanItem, ScanRoot } from "./scan-types.js";

export interface ItemRoot {
  readonly root: ScanRoot;
  readonly realPath: string;
}

export function rootFor(scan: LibraryScan, item: LibraryScanItem): ItemRoot | null {
  let best: ItemRoot | null = null;
  for (const root of scan.roots) {
    if (root.realPath === null || root.mediaType !== item.mediaType) continue;
    if (!isWithinRoot(root.realPath, item.path)) continue;
    if (best === null || root.realPath.length > best.realPath.length) {
      best = { root, realPath: root.realPath };
    }
  }
  return best;
}
