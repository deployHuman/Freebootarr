/** Merge both recovery item kinds into the listing order. */

import type { Settings } from "../settings.js";
import { importHoldItems } from "./import-hold-items.js";
import type { ResolvedItem } from "./shared.js";
import { tagRepairItems } from "./tag-repair-items.js";

export async function collectItems(
  settings: Settings,
  nowMs: number,
  retentionDays: number,
): Promise<ResolvedItem[]> {
  const [tags, holds] = await Promise.all([
    tagRepairItems(settings, nowMs, retentionDays),
    importHoldItems(settings, nowMs, retentionDays),
  ]);
  return [...tags, ...holds].sort((left, right) => {
    const byTime = Date.parse(right.item.createdAt) - Date.parse(left.item.createdAt);
    if (Number.isFinite(byTime) && byTime !== 0) return byTime;
    return left.item.id.localeCompare(right.item.id);
  });
}
