/**
 * The download-poll job handler: settle unproven sends, then advance every
 * tracked grab against the current adapters and settings.
 */

import {
  ACTION,
  DOWNLOAD_STATE,
  WANTED_REASON,
  WANTED_STATE,
  getDecision,
  messageOf,
  type DownloadState,
  type GrabRecord,
  type JobContext,
  type JobHandler,
  type ReconcileOutcome,
  type WantedStore,
} from "@freebootarr/core";
import { buildGrabManager, type AcquisitionDeps } from "../acquisition.js";
import { defaultWantedStore } from "../wanted.js";

export interface DownloadPollHandlerOptions {
  /** Wanted store to read; defaults to the shared process store. */
  readonly wantedStore?: WantedStore;
}

export interface IntentOutcomeView {
  readonly kind: "intent";
  readonly intentId: string;
  readonly grabId: string | null;
  readonly outcome: ReconcileOutcome["outcome"];
  readonly clientItemId: string | null;
}

export interface GrabObservationView {
  readonly kind: "grab";
  readonly grabId: string;
  readonly releaseId: string;
  readonly state: DownloadState;
  readonly reason: string | null;
}

/** The run history's record of one tick; small enough to keep in the run file. */
export type DownloadPollOutcome = IntentOutcomeView | GrabObservationView;

export interface DownloadPollSummary {
  readonly wired: boolean;
  readonly reason?: string;
  readonly reconciled: number;
  readonly observed: number;
  /** Wanted items returned to `wanted` because their grab ended failed or vanished. */
  readonly requeued: number;
  /** Absent only for the no-client no-op, which read nothing. */
  readonly outcomes?: readonly DownloadPollOutcome[];
}

/**
 * Return the wanted items behind a grab that ended `failed` or `vanished` to
 * `wanted`, so the next acquisition pass can search again. A refused import
 * is deliberately not handled here: that needs a person's decision.
 */
function requeueEndedGrabs(
  grabs: readonly GrabRecord[],
  wantedStore: WantedStore,
  context: JobContext,
): number {
  let requeued = 0;
  for (const grab of grabs) {
    if (grab.decisionId === null) continue;
    const decision = getDecision(grab.decisionId);
    if (decision === null || decision.action !== ACTION.grab) continue;
    const items = wantedStore.listWhere(
      (entry) =>
        entry.mediaType === decision.mediaType &&
        entry.subjectKind === decision.subjectKind &&
        entry.subjectId === decision.subjectId &&
        entry.state === WANTED_STATE.grabbed,
    );
    if (items.length === 0) continue;
    const reason = grab.state === DOWNLOAD_STATE.vanished
      ? "grab vanished from the client; back in the queue"
      : `grab failed (${grab.endReason ?? "failed"}); back in the queue`;
    const reasonCode =
      grab.state === DOWNLOAD_STATE.vanished ? WANTED_REASON["grab-vanished"] : WANTED_REASON["grab-failed"];
    for (const item of items) {
      try {
        wantedStore.setState(item.id, WANTED_STATE.wanted, reason, "job:download-poll", reasonCode);
        requeued += 1;
        context.log.info("wanted item returned to wanted after its grab ended", {
          wantedId: item.id,
          subjectId: item.subjectId,
          grabId: grab.id,
          state: grab.state,
        });
      } catch (error) {
        context.log.warn("a wanted item could not be returned to wanted", {
          wantedId: item.id,
          grabId: grab.id,
          reason: messageOf(error),
        });
      }
    }
  }
  return requeued;
}

/**
 * The download poll: settle unproven sends, then advance every tracked grab.
 *
 * Each tick gets current adapters and settings. The shared acquisition
 * runtime, not the adapter lifetime, carries observations and cooldowns.
 *
 * Neither `reconcile` nor `observe` takes an `AbortSignal`, so a timed-out
 * attempt can only be stopped between the two phases. The scheduler still
 * records the timeout and ignores the eventual answer.
 */
export function createDownloadPollHandler(
  deps: AcquisitionDeps,
  options: DownloadPollHandlerOptions = {},
): JobHandler {
  return async (context: JobContext): Promise<DownloadPollSummary> => {
    const built = buildGrabManager(deps, { now: () => context.now });
    if (built.clients.length === 0) {
      return {
        wired: false,
        reason: "no download clients configured",
        reconciled: 0,
        observed: 0,
        requeued: 0,
      };
    }

    const manager = built.manager;
    if (context.signal.aborted) throw new Error("download poll aborted before reconcile");
    const reconciled = await manager.reconcile(context.now);

    if (context.signal.aborted) throw new Error("download poll aborted before observe");
    const observed = await manager.observe(context.now);

    const ended: GrabRecord[] = [];
    for (const outcome of reconciled) {
      if (outcome.outcome !== "abandoned" || outcome.grabId === null) continue;
      const grab = await deps.store.getGrab(outcome.grabId);
      if (grab !== null && (grab.state === DOWNLOAD_STATE.failed || grab.state === DOWNLOAD_STATE.vanished)) ended.push(grab);
    }
    for (const result of observed) {
      if (result.grab.state === DOWNLOAD_STATE.failed || result.grab.state === DOWNLOAD_STATE.vanished) ended.push(result.grab);
    }
    let requeued = 0;
    if (ended.length > 0) {
      try {
        requeued = requeueEndedGrabs(
          ended,
          options.wantedStore ?? defaultWantedStore(),
          context,
        );
      } catch (error) {
        context.log.warn("wanted items could not be returned to wanted after a failed grab", {
          reason: messageOf(error),
        });
      }
    }

    const outcomes: DownloadPollOutcome[] = [
      ...reconciled.map((outcome) => ({
        kind: "intent" as const,
        intentId: outcome.intentId,
        grabId: outcome.grabId,
        outcome: outcome.outcome,
        clientItemId: outcome.clientItemId,
      })),
      ...observed.map((result) => ({
        kind: "grab" as const,
        grabId: result.grab.id,
        releaseId: result.grab.releaseId,
        state: result.grab.state,
        reason: result.reason,
      })),
    ];

    return {
      wired: true,
      reconciled: reconciled.length,
      observed: observed.length,
      requeued,
      outcomes,
    };
  };
}

