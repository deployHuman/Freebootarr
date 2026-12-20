/**
 * Observation of active grabs: read the client, apply the state machine and
 * persist the transition.
 */

import { ClientError, type DownloadClient, type ClientItem } from "../../clients/types.js";
import type { Logger } from "../../logs/logger.js";
import {
  ABSENT_OBSERVATION,
  UNREACHABLE_OBSERVATION,
  transition,
  type ClientObservation,
  type StallPolicy,
} from "../machine.js";
import {
  DOWNLOAD_STATE,
  isTerminalDownloadState,
  type GrabRecord,
} from "../types.js";
import { isMarkerTag, removeMarkerTag } from "./intent.js";
import type { GrabJournal } from "./journal.js";
import type { GrabPolicy } from "./policy.js";
import { messageOf } from "../../errors.js";

export interface ObserveResult {
  readonly grab: GrabRecord;
  readonly reason: string | null;
}

export interface GrabObserverOptions {
  readonly clients: readonly DownloadClient[];
  readonly journal: GrabJournal;
  readonly policy: GrabPolicy;
  readonly logger: Logger;
  readonly stallPolicy: Required<StallPolicy>;
  readonly vanishAfterMisses: number;
  readonly vanishGraceMs: number;
  readonly sentGraceMs: number;
}

export class GrabObserver {
  private readonly clients: readonly DownloadClient[];
  private readonly journal: GrabJournal;
  private readonly policy: GrabPolicy;
  private readonly logger: Logger;
  private readonly stallPolicy: Required<StallPolicy>;
  private readonly vanishAfterMisses: number;
  private readonly vanishGraceMs: number;
  private readonly sentGraceMs: number;

  constructor(options: GrabObserverOptions) {
    this.clients = options.clients;
    this.journal = options.journal;
    this.policy = options.policy;
    this.logger = options.logger;
    this.stallPolicy = options.stallPolicy;
    this.vanishAfterMisses = options.vanishAfterMisses;
    this.vanishGraceMs = options.vanishGraceMs;
    this.sentGraceMs = options.sentGraceMs;
  }

  async observe(at: number): Promise<readonly ObserveResult[]> {
    const results: ObserveResult[] = [];

    for (const grab of await this.journal.activeGrabs()) {
      // A grab with no client item yet is reconcile's business, not the poller's.
      if (grab.clientItemId === null) continue;

      const client = this.clients.find((candidate) => candidate.id === grab.clientId);
      let observation: ClientObservation;
      let seenAt: number | null = null;
      let reachable = true;

      try {
        if (client === undefined) {
          throw new ClientError("unavailable", `no such client: ${grab.clientId}`);
        }
        const item = await client.get(grab.clientItemId);
        if (item === null) {
          const requiredGrace =
            grab.state === DOWNLOAD_STATE.sent ? this.sentGraceMs : this.vanishGraceMs;
          const confirmed = this.policy.noteAbsent(
            grab.id,
            at,
            this.vanishAfterMisses,
            requiredGrace,
          );
          // Until it is confirmed, treat the read like an unreachable client:
          // the state holds and the stall clock freezes.
          observation = confirmed ? ABSENT_OBSERVATION : UNREACHABLE_OBSERVATION;
        } else {
          this.policy.clearAbsent(grab.id);
          observation = { present: true, state: item.state, progress: item.progress };
          seenAt = at;
          await this.removeMarker(client, grab, item);
        }
      } catch (error) {
        // Not logged at warn: a client that is down produces this once per
        // grab per poll. The message still names what the bound refused
        // (`too-large`, `auth`) when the read failed for that reason.
        this.logger.debug("download client read failed", {
          grabId: grab.id,
          clientId: grab.clientId,
          message: messageOf(error),
        });
        reachable = false;
        observation = UNREACHABLE_OBSERVATION;
      }

      const elapsedMs = this.policy.elapsedSinceProgress(grab.id, observation, reachable, at);
      const { next, reason } = transition(grab.state, observation, this.stallPolicy, elapsedMs);

      let updated: GrabRecord = {
        ...grab,
        state: next,
        lastSeenAt: seenAt ?? grab.lastSeenAt,
      };
      if (isTerminalDownloadState(next)) {
        this.policy.settleTerminal(grab.id, grab.releaseId, next, reason);
        // The reason is what a person reads later; the state alone is too coarse.
        updated = { ...updated, endReason: reason ?? next };
      }
      this.policy.settleAfterTransition(grab.releaseId, next, reason, at);

      await this.journal.persist(updated);
      if (next === DOWNLOAD_STATE.finished) {
        this.logger.info("download finished", { grabId: updated.id, releaseId: updated.releaseId });
      }
      // Only the crossing into `stalled` is news; every later poll repeats
      // the same observation and would bury the transition.
      if (next === DOWNLOAD_STATE.stalled && grab.state !== DOWNLOAD_STATE.stalled) {
        this.logger.warn("download stalled", {
          grabId: updated.id,
          releaseId: updated.releaseId,
          elapsedMs,
        });
      }
      results.push({ grab: updated, reason });
    }

    return results;
  }

  /** Clears a marker an older send left behind while the grab is still active. */
  private async removeMarker(
    client: DownloadClient,
    grab: GrabRecord,
    item: ClientItem,
  ): Promise<void> {
    if (!item.tags.some(isMarkerTag)) return;
    const intent = await this.journal.getIntent(grab.intentId);
    if (intent !== null && item.tags.includes(intent.marker)) {
      await removeMarkerTag(client, item.id, intent.marker, this.logger);
    }
  }
}
