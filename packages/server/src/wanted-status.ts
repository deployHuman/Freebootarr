/**
 * Wanted items joined to the evidence behind their acquisition state.
 *
 * The wanted store is a JSON file and the attempt/decision/grab records are
 * SQLite rows. A card is only useful when those are read together, so both the
 * wanted list and Discover's Browse cards call this one composition.
 */

import {
  decisionScopeKey,
  isDownloadedGrabState,
  listOutsideMatches,
  mediaAcquireEnabled,
  mediaEnabled,
  selectLatestWantedAcquireAttempts,
  selectWantedDecisionOutcomes,
  wantedAcquireStatusOf,
  type GrabRecord,
  type GrabStore,
  type Settings,
  type WantedAcquireStatus,
  type WantedItem,
  type WantedStatusDecision,
} from "@freebootarr/core";
import { grabStore as processGrabStore } from "./downloads.js";

export interface WantedStatusOptions {
  readonly settings: Settings;
  readonly now?: string;
  readonly store?: GrabStore;
}

export async function wantedStatusMap(
  items: readonly WantedItem[],
  options: WantedStatusOptions,
): Promise<Map<string, WantedAcquireStatus>> {
  const result = new Map<string, WantedAcquireStatus>();
  if (items.length === 0) return result;

  const attempts = selectLatestWantedAcquireAttempts(items.map((item) => item.id));
  const decisionInputs: {
    mediaType: string;
    subjectKind: string;
    subjectId: string;
    runId: string;
  }[] = [];
  for (const item of items) {
    const attempt = attempts.get(item.id);
    if (attempt !== undefined && attempt.run_id !== null) {
      decisionInputs.push({
        mediaType: item.mediaType,
        subjectKind: item.subjectKind,
        subjectId: item.subjectId,
        runId: attempt.run_id,
      });
    }
  }
  const decisionsByKey = new Map<string, WantedStatusDecision[]>();
  for (const row of selectWantedDecisionOutcomes(decisionInputs)) {
    if (row.run_id === null) continue;
    const key = decisionScopeKey({
      mediaType: row.media_type,
      subjectKind: row.subject_kind,
      subjectId: row.subject_id,
      runId: row.run_id,
    });
    const list = decisionsByKey.get(key);
    const decision: WantedStatusDecision = {
      outcome: row.outcome,
      gate: row.gate,
      reasonsJson: row.reasons_json,
    };
    if (list === undefined) decisionsByKey.set(key, [decision]);
    else list.push(decision);
  }

  const store = options.store ?? processGrabStore();
  const now = options.now ?? new Date().toISOString();
  const outsideByWanted = new Map<string, { clientId: string; itemName: string }>();
  if (options.settings.import.match_outside_downloads) {
    for (const match of listOutsideMatches({ wantedIds: items.map((item) => item.id) })) {
      if (!outsideByWanted.has(match.wantedId)) {
        outsideByWanted.set(match.wantedId, { clientId: match.clientId, itemName: match.itemName });
      }
    }
  }
  let liveByRelease: Map<string, GrabRecord> | null = null;
  const liveGrabFor = async (releaseId: string, failedGrabId: string): Promise<GrabRecord | null> => {
    if (liveByRelease === null) {
      liveByRelease = new Map();
      for (const candidate of await store.listGrabs()) {
        if (!isDownloadedGrabState(candidate.state)) continue;
        const current = liveByRelease.get(candidate.releaseId);
        if (current === undefined || candidate.createdAt >= current.createdAt) {
          liveByRelease.set(candidate.releaseId, candidate);
        }
      }
    }
    const live = liveByRelease.get(releaseId) ?? null;
    return live !== null && live.id !== failedGrabId ? live : null;
  };

  for (const item of items) {
    const attempt = attempts.get(item.id) ?? null;
    const grabId = attempt?.grab_id ?? null;
    const grab = grabId === null ? null : await store.getGrab(grabId);
    // A refused duplicate names a grab that failed, while an older grab for the
    // same release is still finished or downloading in the client: show that
    // copy instead of reporting the refusal alone.
    const existingGrab =
      grab !== null && !isDownloadedGrabState(grab.state)
        ? await liveGrabFor(grab.releaseId, grab.id)
        : null;
    const decisions =
      attempt?.run_id === null || attempt?.run_id === undefined
        ? []
        : decisionsByKey.get(
            decisionScopeKey({
              mediaType: item.mediaType,
              subjectKind: item.subjectKind,
              subjectId: item.subjectId,
              runId: attempt.run_id,
            }),
          ) ?? [];
    result.set(
      item.id,
      wantedAcquireStatusOf({
        item,
        attempt:
          attempt === null
            ? null
            : {
                outcome: attempt.outcome,
                at: attempt.at,
                runId: attempt.run_id,
                decisionId: attempt.decision_id,
                grabId: attempt.grab_id,
                detail: attempt.detail,
              },
        decisions,
        grab:
          grab === null
            ? null
            : { state: grab.state, decisionId: grab.decisionId, endReason: grab.endReason },
        existingGrab:
          existingGrab === null
            ? null
            : {
                state: existingGrab.state,
                decisionId: existingGrab.decisionId,
                endReason: existingGrab.endReason,
              },
        outsideMatch: outsideByWanted.get(item.id) ?? null,
        now,
        retryAfterHours: options.settings.acquisition.auto.retry_after_hours,
        mediaEnabled: mediaEnabled(item.mediaType, options.settings),
        acquireEnabled: mediaAcquireEnabled(item.mediaType, options.settings),
      }),
    );
  }
  return result;
}
