/**
 * The pure diff between a playlist's desired tracks and its current entries.
 *
 * Playlists tolerate duplicate tracks, so removal names playlist entries
 * (`entryId`), never tracks. The plan keeps the longest prefix already in the
 * desired order, drops stale and duplicate entries, and appends what is
 * missing. When the surviving entries are not a prefix — a template change
 * recreated the list, a person reordered it, or an album resolved late ahead
 * of an already-added one — the plan rebuilds the playlist so the next sync
 * sees it unchanged.
 */

import type { MediaPlaylistEntry } from "../integrations/media-server.js";

export interface PlaylistDiffPlan {
  readonly rebuild: boolean;
  readonly removeEntryIds: readonly string[];
  readonly addItemIds: readonly string[];
  readonly added: number;
  readonly removed: number;
  readonly unchanged: boolean;
}

export function planPlaylistDiff(
  desiredItemIds: readonly string[],
  current: readonly MediaPlaylistEntry[],
): PlaylistDiffPlan {
  const desired: string[] = [];
  const wanted = new Set<string>();
  for (const id of desiredItemIds) {
    if (id.length === 0 || wanted.has(id)) continue;
    wanted.add(id);
    desired.push(id);
  }

  if (current.length === 0) {
    return {
      rebuild: false,
      removeEntryIds: [],
      addItemIds: desired,
      added: desired.length,
      removed: 0,
      unchanged: desired.length === 0,
    };
  }

  const seen = new Set<string>();
  const stale: string[] = [];
  const kept: string[] = [];
  for (const entry of current) {
    if (wanted.has(entry.itemId) && !seen.has(entry.itemId)) {
      seen.add(entry.itemId);
      kept.push(entry.itemId);
    } else {
      stale.push(entry.entryId);
    }
  }

  let prefix = true;
  for (let index = 0; index < kept.length; index += 1) {
    if (kept[index] !== desired[index]) {
      prefix = false;
      break;
    }
  }

  if (prefix) {
    const add = desired.slice(kept.length);
    return {
      rebuild: false,
      removeEntryIds: stale,
      addItemIds: add,
      added: add.length,
      removed: stale.length,
      unchanged: stale.length === 0 && add.length === 0,
    };
  }

  return {
    rebuild: true,
    removeEntryIds: current.map((entry) => entry.entryId),
    addItemIds: desired,
    added: desired.length,
    removed: current.length,
    unchanged: false,
  };
}
