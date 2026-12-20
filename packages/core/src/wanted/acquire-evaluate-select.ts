/**
 * Target selection, cooldown and attempt bookkeeping for the wanted
 * acquisition pass.
 */

import { acquisitionEnabled } from "../media/index.js";
import type { Settings } from "../settings/specs.js";
import {
  insertWantedAcquireAttempt,
  selectLatestWantedAcquireAttempt,
  type WantedAcquireOutcome,
} from "../persist/wanted-acquire.js";
import { ACQUIRE_OUTCOME, type WantedAcquireDeps } from "./acquire-types.js";
import { wantedReleaseIsFuture } from "./release.js";
import { WANTED_STATE, type WantedItem } from "./types.js";

export function cooldownActive(
  wantedIdValue: string,
  settings: Settings,
  nowIso: string,
  force: boolean,
): boolean {
  if (force) return false;
  const hours = settings.acquisition.auto.retry_after_hours;
  if (hours <= 0) return false;
  const latest = selectLatestWantedAcquireAttempt(wantedIdValue);
  if (latest === null) return false;
  if (latest.outcome === ACQUIRE_OUTCOME.skipped || latest.outcome === ACQUIRE_OUTCOME.grabbed) {
    return false;
  }
  const latestMs = Date.parse(latest.at);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(latestMs) || !Number.isFinite(nowMs)) return false;
  return nowMs - latestMs < hours * 3_600_000;
}

export function selectTargets(deps: WantedAcquireDeps, settings: Settings): WantedItem[] {
  if (deps.wantedIds !== undefined) {
    return deps.wantedIds
      .map((id) => deps.store.get(id))
      .filter((item): item is WantedItem => item !== null);
  }
  return deps.store
    .list({ state: WANTED_STATE.wanted })
    .filter(
      (item) =>
        acquisitionEnabled(item.mediaType, settings) &&
        !wantedReleaseIsFuture(item.releaseDate, deps.now),
    )
    .sort(
      (left, right) =>
        left.updatedAt.localeCompare(right.updatedAt) || left.id.localeCompare(right.id),
    );
}

interface AttemptJournalExtra {
  readonly decisionId?: number | null;
  readonly grabId?: string | null;
  readonly releaseIdentity?: string | null;
  readonly detail?: string | null;
}

export function journalAttempt(
  wanted: WantedItem,
  at: string,
  runId: string,
  outcome: WantedAcquireOutcome,
  extra: AttemptJournalExtra = {},
): void {
  insertWantedAcquireAttempt({
    wantedId: wanted.id,
    subjectId: wanted.subjectId,
    mediaType: wanted.mediaType,
    at,
    outcome,
    ...extra,
    runId,
  });
}
