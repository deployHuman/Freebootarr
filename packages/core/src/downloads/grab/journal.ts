/**
 * Durable grab and intent access above `GrabStore`, including record creation.
 */

import { randomUUID } from "node:crypto";

import {
  SEND_INTENT_STATE,
  blockingSend,
  enforceGrabQuota,
  isTerminalDownloadState,
  type DownloadState,
  type GrabAdmissionQuota,
  type GrabRecord,
  type GrabStore,
  type SendAdmission,
  type SendIntent,
} from "../types.js";
import { PendingSendError } from "./outcome.js";

export class GrabJournal {
  private readonly store: GrabStore;

  constructor(store: GrabStore) {
    this.store = store;
  }

  /**
   * The grabs the poller can act on, through the bounded read when the store
   * has one. The fallback keeps an older injected store working; it is the
   * memory read, so it is the same answer, not a different one.
   */
  async activeGrabs(): Promise<readonly GrabRecord[]> {
    if (this.store.listActive !== undefined) return this.store.listActive();
    const grabs = await this.store.listGrabs();
    return grabs.filter((grab) => !isTerminalDownloadState(grab.state));
  }

  /** One intent by id, for a caller that holds a grab's `intentId`. */
  async getIntent(id: string): Promise<SendIntent | null> {
    return id.length === 0 ? null : this.store.getIntent(id);
  }

  async listPendingIntents(): Promise<readonly SendIntent[]> {
    return this.store.listPendingIntents === undefined
      ? (await this.store.listIntents()).filter(
          (intent) => intent.state === SEND_INTENT_STATE.pending,
        )
      : await this.store.listPendingIntents();
  }

  async intendedCountsByClient(): Promise<ReadonlyMap<string, number>> {
    if (this.store.countIntentsByClient !== undefined) {
      return this.store.countIntentsByClient();
    }
    // Only a count is needed for the cursor. Reading every intent to count the
    // same-client ones made each send allocate the whole history.
    const counts = new Map<string, number>();
    for (const intent of await this.store.listIntents()) {
      counts.set(intent.clientId, (counts.get(intent.clientId) ?? 0) + 1);
    }
    return counts;
  }

  async expectedIdFor(releaseId: string, clientId: string): Promise<string | null> {
    if (this.store.latestIntentFor !== undefined) {
      return (await this.store.latestIntentFor(releaseId, clientId))?.expectedId ?? null;
    }
    const intents = await this.store.listIntents();
    let latest: SendIntent | null = null;
    for (const intent of intents) {
      if (intent.releaseId !== releaseId || intent.clientId !== clientId) continue;
      if (intent.expectedId === null) continue;
      if (latest === null || intent.createdAt >= latest.createdAt) latest = intent;
    }
    return latest?.expectedId ?? null;
  }

  async findGrabByIntent(intent: SendIntent): Promise<GrabRecord | null> {
    if (intent.grabId !== undefined) return this.store.getGrab(intent.grabId);
    // The store answers the question directly when it can. Falling back to the
    // whole ledger is deliberate: a terminal grab must still be adoptable when
    // its intent was never linked, and the active set would hide it.
    if (this.store.findByIntent !== undefined) return this.store.findByIntent(intent.id);
    const owners = (await this.store.listGrabs()).filter((grab) => grab.intentId === intent.id);
    return owners.length === 1 ? owners[0] ?? null : null;
  }

  async beginSend(
    grab: GrabRecord,
    intent: SendIntent,
    refused?: SendIntent,
    quota?: GrabAdmissionQuota,
  ): Promise<SendAdmission> {
    if (this.store.beginSend !== undefined) return this.store.beginSend(grab, intent, refused, quota);

    // Older injected stores still work; only a store with the transactional
    // port can guarantee atomic visibility to another process or on restart.
    const [grabs, intents] = await Promise.all([this.store.listGrabs(), this.store.listIntents()]);
    const admission = blockingSend(grab.releaseId, grabs, intents, refused?.id);
    if (!admission.accepted) return admission;
    if (refused !== undefined) {
      const current = grabs.find((candidate) => candidate.id === grab.id) ?? null;
      if (current?.intentId !== refused.id || !intents.some(
        (candidate) => candidate.id === refused.id &&
          candidate.state === SEND_INTENT_STATE.pending,
      )) return { accepted: false, existing: current };
      await this.store.saveIntent(refused);
    } else {
      enforceGrabQuota(quota, grab.createdAt, (since) =>
        grabs.filter((record) => record.createdAt >= since).length);
    }
    await this.store.saveGrab(grab);
    await this.store.saveIntent(intent);
    return admission;
  }

  async settleSend(grab: GrabRecord, intent: SendIntent): Promise<boolean> {
    if (this.store.settleSend !== undefined) return this.store.settleSend(grab, intent);
    const pending = await this.store.getIntent(intent.id);
    if (pending?.state !== SEND_INTENT_STATE.pending ||
      (pending.grabId !== undefined && pending.grabId !== grab.id)) return false;
    await this.store.saveGrab(grab);
    await this.store.saveIntent(intent);
    return true;
  }

  async finishSend(grab: GrabRecord, intent: SendIntent): Promise<GrabRecord> {
    if (await this.settleSend(grab, intent)) return grab;
    const current = await this.store.getGrab(grab.id);
    if (current === null) throw new PendingSendError();
    return current;
  }

  newGrab(input: {
    releaseId: string;
    title?: string | null | undefined;
    at: number;
    state: DownloadState;
    clientId?: string;
    clientItemId?: string | null;
    attempts?: number;
    intentId?: string;
    endReason?: string | null | undefined;
    decisionId?: number | null | undefined;
  }): GrabRecord {
    return {
      id: this.newId("grab"),
      releaseId: input.releaseId,
      title: input.title ?? null,
      intentId: input.intentId ?? "",
      clientId: input.clientId ?? "",
      clientItemId: input.clientItemId ?? null,
      state: input.state,
      attempts: input.attempts ?? 0,
      lastSeenAt: input.at,
      createdAt: input.at,
      endReason: input.endReason ?? null,
      // An intent carries no decision id, so a record adopted from one can only
      // say "none"; a record built from an existing grab spreads that grab and
      // keeps its link.
      decisionId: input.decisionId ?? null,
    };
  }

  newId(prefix: string): string {
    return `${prefix}-${randomUUID()}`;
  }

  async persist(record: GrabRecord): Promise<GrabRecord> {
    await this.store.saveGrab(record);
    return record;
  }
}
