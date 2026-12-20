/**
 * Reconciliation of pending sends whose outcome never came back.
 */

import type { ClientItem, DownloadClient } from "../../clients/types.js";
import type { Logger } from "../../logs/logger.js";
import { GRAB_END_REASON } from "../end-reason.js";
import {
  DOWNLOAD_STATE,
  SEND_INTENT_STATE,
  type GrabRecord,
  type SendIntent,
} from "../types.js";
import { matchesIntent, removeMarkerTag } from "./intent.js";
import type { GrabJournal } from "./journal.js";
import { isOutboundGrab } from "./outbound.js";
import type { GrabPolicy } from "./policy.js";

export interface ReconcileOutcome {
  readonly intentId: string;
  readonly grabId: string | null;
  readonly outcome: "adopted" | "abandoned" | "unreachable";
  readonly clientItemId: string | null;
}

export interface GrabReconcilerOptions {
  readonly clients: readonly DownloadClient[];
  readonly journal: GrabJournal;
  readonly policy: GrabPolicy;
  readonly logger: Logger;
  readonly graceMs: number;
}

export class GrabReconciler {
  private readonly clients: readonly DownloadClient[];
  private readonly journal: GrabJournal;
  private readonly policy: GrabPolicy;
  private readonly logger: Logger;
  private readonly graceMs: number;

  constructor(options: GrabReconcilerOptions) {
    this.clients = options.clients;
    this.journal = options.journal;
    this.policy = options.policy;
    this.logger = options.logger;
    this.graceMs = options.graceMs;
  }

  async reconcile(at: number): Promise<readonly ReconcileOutcome[]> {
    const outcomes: ReconcileOutcome[] = [];
    const intents = await this.journal.listPendingIntents();

    for (const intent of intents) {
      if (intent.grabId !== undefined && isOutboundGrab(intent.grabId)) continue;
      if (at - intent.createdAt < this.graceMs) continue;

      const client = this.clients.find((candidate) => candidate.id === intent.clientId);
      let found: ClientItem | null;
      try {
        if (client === undefined) throw new Error("the client is not configured");
        found = await this.lookup(client, intent);
      } catch {
        // Unreachable is not absence: leave the intent pending.
        outcomes.push({
          intentId: intent.id,
          grabId: intent.grabId ?? null,
          outcome: "unreachable",
          clientItemId: null,
        });
        continue;
      }

      const settled = await this.reconcileSend(intent, found, at);
      if (settled !== null) {
        if (found !== null) await removeMarkerTag(client, found.id, intent.marker, this.logger);
        outcomes.push(settled);
      }
    }

    return outcomes;
  }

  private async lookup(client: DownloadClient, intent: SendIntent): Promise<ClientItem | null> {
    if (intent.expectedId !== null) {
      const byId = await client.get(intent.expectedId);
      if (byId !== null) return byId;
    }
    const items = await client.list();
    const matches = items.filter((item) => matchesIntent(item, intent));
    if (matches.length > 1) throw new Error("more than one client item matches the pending send");
    return matches[0] ?? null;
  }

  private async reconcileSend(
    intent: SendIntent,
    item: ClientItem | null,
    at: number,
  ): Promise<ReconcileOutcome | null> {
    const existing = await this.journal.findGrabByIntent(intent);
    const state = item === null ? DOWNLOAD_STATE.failed : DOWNLOAD_STATE.sent;
    const endReason = item === null ? GRAB_END_REASON.neverArrived : null;
    const clientItemId = item?.id ?? null;
    const original = existing ?? this.journal.newGrab({
      releaseId: intent.releaseId, at: intent.createdAt, state, intentId: intent.id,
    });
    const grab: GrabRecord = {
      ...original,
      state,
      clientId: intent.clientId,
      clientItemId,
      lastSeenAt: at,
      attempts: Math.max(1, original.attempts),
      endReason,
    };
    const settled = await this.journal.settleSend(grab, {
      ...intent,
      grabId: grab.id,
      state: item === null ? SEND_INTENT_STATE.abandoned : SEND_INTENT_STATE.resolved,
      expectedId: item?.id ?? intent.expectedId,
      resolvedAt: at,
    });
    if (!settled) return null;
    if (item === null) {
      this.logger.warn("intent abandoned, never arrived", { intentId: intent.id, releaseId: intent.releaseId });
    } else {
      this.policy.noteAdopted(grab.id, item.progress, at);
    }
    return {
      intentId: intent.id, grabId: grab.id, outcome: item === null ? "abandoned" : "adopted", clientItemId,
    };
  }
}
