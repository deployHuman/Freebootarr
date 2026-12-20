/** Shared roots, expiry and paging helpers for the recovery units. */

import path from "node:path";

import { CONFIG } from "../config/index.js";
import { heldRetentionDays } from "../import/held.js";
import { libraryRoots } from "../media/index.js";
import { selectLibraryScanRootPaths } from "../persist/index.js";
import type { Settings } from "../settings.js";
import { MS_PER_DAY } from "../time.js";
import type { RecoveryItem } from "./types.js";

export interface ResolvedItem {
  readonly item: RecoveryItem;
  readonly root: string;
}

export function clampLimit(value: number | undefined): number {
  const raw = Number.isFinite(value) && (value ?? 0) > 0
    ? Math.floor(value as number)
    : CONFIG.list.defaultLimit.default;
  return Math.min(Math.max(raw, 1), CONFIG.list.maxLimit.default);
}

export function clampOffset(value: number | undefined): number {
  return Number.isFinite(value) && (value ?? -1) >= 0 ? Math.floor(value as number) : 0;
}

export function recoveryRetentionDays(settings: Pick<Settings, "recovery">): number {
  return heldRetentionDays(settings);
}

export function configuredRoots(settings: Settings): string[] {
  const roots = new Set<string>();
  const shared = settings.import.library_root.trim();
  if (shared.length > 0) roots.add(path.resolve(shared));
  for (const root of Object.values(libraryRoots(settings))) {
    const trimmed = root.trim();
    if (trimmed.length > 0) roots.add(path.resolve(trimmed));
  }
  // A scan may have walked a root that was never saved as a setting; holds
  // under that root still belong to this install and stay recoverable.
  for (const root of selectLibraryScanRootPaths()) roots.add(path.resolve(root));
  return [...roots];
}

export function expiryFor(createdAt: string, retentionDays: number): string | null {
  if (retentionDays <= 0) return null;
  const at = Date.parse(createdAt);
  if (!Number.isFinite(at)) return null;
  return new Date(at + retentionDays * MS_PER_DAY).toISOString();
}
