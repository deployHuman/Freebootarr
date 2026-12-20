/**
 * The send path: pick a client, make the send durable, send, and fail over
 * only on a definite refusal.
 */

import type {
  AddResult,
  ClientErrorKind,
  DownloadClient,
} from "../../clients/types.js";
import type { DownloadProtocol } from "../../domain.js";
import type { Logger } from "../../logs/logger.js";
import { GRAB_END_REASON, sendRefusedReason } from "../end-reason.js";
import {
  DOWNLOAD_STATE,
  SEND_INTENT_STATE,
  type GrabAdmissionQuota,
  type GrabRecord,
  type SendIntent,
} from "../types.js";
import { orderCandidates } from "./failover.js";
import { createMarker, removeMarkerTag } from "./intent.js";
import type { GrabJournal } from "./journal.js";
import { isDefiniteRefusal, PendingSendError } from "./outcome.js";
import { withOutboundGrab } from "./outbound.js";
import type { GrabPolicy } from "./policy.js";

export interface GrabRequest {
  readonly releaseId: string;
  readonly link: string;
  /** Tried first when it is a resting-free client of the release's protocol. */
  readonly preferredClientId?: string;
  /**
   * The decision that approved this send. Optional because a manual grab has
   * no decision and must still work; a null is recorded as "none".
   */
  readonly decisionId?: number | null;
  /**
   * The client category this send is filed under. The caller knows the
   * release's media type; the manager does not, so the mapping is decided there
   * and only the resulting name arrives here. It wins over `categoryFor`, which
   * stays the last-resort lookup for a caller that has no name.
   */
  readonly category?: string;
  /** The release title, used when a client must name a payload add. */
  readonly title?: string;
  /** A payload the indexer fetched with its own session; see `AddRequest.payload`. */
  readonly payload?: {
    readonly bytes: Uint8Array;
    readonly filename: string;
    readonly contentType: string;
  };
  /** Omit when disabled. It applies only to a new admission, not reuse or failover. */
  readonly quota?: GrabAdmissionQuota;
}

export interface GrabSenderOptions {
  readonly clients: readonly DownloadClient[];
  readonly journal: GrabJournal;
  readonly policy: GrabPolicy;
  readonly clock: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly attemptsPerGrab: number;
  readonly failover: boolean;
  readonly protocolOf: (releaseId: string) => DownloadProtocol;
  readonly categoryFor: (releaseId: string) => string | undefined;
  readonly retrySpacingMs: number;
  readonly logger: Logger;
}

export class GrabSender {
  private readonly clients: readonly DownloadClient[];
  private readonly journal: GrabJournal;
  private readonly policy: GrabPolicy;
  private readonly clock: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly attemptsPerGrab: number;
  private readonly failover: boolean;
  private readonly protocolOf: (releaseId: string) => DownloadProtocol;
  private readonly categoryFor: (releaseId: string) => string | undefined;
  private readonly retrySpacingMs: number;
  private readonly logger: Logger;

  constructor(options: GrabSenderOptions) {
    this.clients = options.clients;
    this.journal = options.journal;
    this.policy = options.policy;
    this.clock = options.clock;
    this.sleep = options.sleep;
    this.attemptsPerGrab = options.attemptsPerGrab;
    this.failover = options.failover;
    this.protocolOf = options.protocolOf;
    this.categoryFor = options.categoryFor;
    this.retrySpacingMs = options.retrySpacingMs;
    this.logger = options.logger;
  }

  async grab(request: GrabRequest): Promise<GrabRecord> {
    const { releaseId, link, decisionId } = request;
    const at = this.clock();

    if (this.policy.isTurnedDown(releaseId)) {
      return this.journal.persist(
        this.journal.newGrab({
          releaseId,
          decisionId,
          title: request.title,
          at,
          state: DOWNLOAD_STATE.failed,
          endReason: GRAB_END_REASON.turnedDown,
        }),
      );
    }

    const retryAt = this.policy.nextSendAt(releaseId);
    if (retryAt !== null && retryAt > at) {
      // Never blind-retry after a stall: the next send waits out the streak.
      return this.journal.persist(
        this.journal.newGrab({
          releaseId,
          decisionId,
          title: request.title,
          at,
          state: DOWNLOAD_STATE.paused,
          endReason: GRAB_END_REASON.retryWait,
        }),
      );
    }

    const protocol = this.protocolOf(releaseId);
    const candidates = await this.candidates(protocol, request.preferredClientId, at);
    if (candidates.length === 0) {
      const anyOfProtocol = this.clients.some((client) => client.protocol === protocol);
      return this.journal.persist(
        this.journal.newGrab({
          releaseId,
          decisionId,
          title: request.title,
          at,
          state: DOWNLOAD_STATE.paused,
          endReason: anyOfProtocol ? GRAB_END_REASON.clientsResting : GRAB_END_REASON.needsADecision,
        }),
      );
    }

    const record = this.journal.newGrab({
      releaseId, decisionId, title: request.title, at, state: DOWNLOAD_STATE.queued,
    });
    return withOutboundGrab(record.id, () =>
      this.sendToCandidates(
        record,
        link,
        candidates,
        request.quota,
        request.category,
        request.title,
        request.payload,
      ));
  }

  private async sendToCandidates(
    initial: GrabRecord,
    link: string,
    candidates: readonly DownloadClient[],
    quota?: GrabAdmissionQuota,
    requestedCategory?: string,
    title?: string,
    payload?: { bytes: Uint8Array; filename: string; contentType: string },
  ): Promise<GrabRecord> {
    const { releaseId } = initial;
    const category = requestedCategory ?? this.categoryFor(releaseId) ?? null;
    let record = initial;
    let refused: { intent: SendIntent; kind: ClientErrorKind } | undefined;

    for (const client of candidates) {
      if (record.attempts >= this.attemptsPerGrab) break;
      if (!this.failover && record.attempts >= 1) break;
      if (this.policy.isResting(client.id, this.clock())) continue;
      if (record.attempts > 0 && this.retrySpacingMs > 0) await this.sleep(this.retrySpacingMs);

      const intent: SendIntent = {
        id: this.journal.newId("intent"),
        grabId: record.id,
        clientId: client.id,
        releaseId,
        link,
        category,
        marker: createMarker(),
        expectedId: await this.journal.expectedIdFor(releaseId, client.id),
        state: SEND_INTENT_STATE.pending,
        createdAt: this.clock(),
        resolvedAt: null,
      };
      const next: GrabRecord = {
        ...record, intentId: intent.id, clientId: client.id, attempts: record.attempts + 1,
      };
      // The old intent remains the claim until its definite refusal and the
      // next pending intent can be written together. There is no gap for a
      // concurrent request to claim the release between failover attempts.
      const admission = await this.journal.beginSend(next, intent, refused?.intent, quota);
      if (!admission.accepted) {
        if (admission.existing === null) throw new PendingSendError();
        return admission.existing;
      }
      if (refused !== undefined) {
        this.logger.warn("client refused, trying the next", {
          clientId: refused.intent.clientId,
          kind: refused.kind,
          attempts: record.attempts,
        });
      }
      record = next;

      let result: AddResult;
      try {
        result = await client.add({
          link,
          ...(title === undefined ? {} : { name: title }),
          ...(payload === undefined ? {} : { payload }),
          category: category ?? undefined,
          tags: [intent.marker],
        });
      } catch (error) {
        if (isDefiniteRefusal(error)) {
          this.policy.markResting(client.id);
          refused = {
            intent: { ...intent, state: SEND_INTENT_STATE.abandoned, resolvedAt: this.clock() },
            kind: error.kind,
          };
          continue;
        }
        // The original pending intent still owns the release. Even an
        // unclassified failure may have landed and must not fail over.
        this.logger.error("unknown outcome after a send; no failover", {
          releaseId,
          clientId: client.id,
        });
        return this.journal.persist({ ...record, state: DOWNLOAD_STATE.sent });
      }

      const resolved: SendIntent = {
        ...intent,
        state: SEND_INTENT_STATE.resolved,
        expectedId: result.id,
        resolvedAt: this.clock(),
      };
      const sent = await this.journal.finishSend({
        ...record,
        clientItemId: result.id,
        state: DOWNLOAD_STATE.sent,
      }, resolved);
      await removeMarkerTag(client, result.id, intent.marker, this.logger);
      this.policy.noteSent(sent.id, client.id, this.clock());
      this.logger.info("grab sent", { releaseId, clientId: client.id, attempts: sent.attempts });
      return sent;
    }

    const failed: GrabRecord = {
      ...record,
      state: DOWNLOAD_STATE.failed,
      endReason: refused === undefined ? GRAB_END_REASON.sendFailed : sendRefusedReason(refused.kind),
    };
    this.logger.warn("no client could take the release", { releaseId, kind: refused?.kind });
    return refused === undefined ? this.journal.persist(failed) : this.journal.finishSend(failed, refused.intent);
  }

  private candidates(
    protocol: DownloadProtocol,
    preferredClientId: string | undefined,
    at: number,
  ): Promise<readonly DownloadClient[]> {
    return orderCandidates(
      this.clients,
      protocol,
      preferredClientId,
      at,
      (clientId, when) => this.policy.isResting(clientId, when),
      () => this.journal.intendedCountsByClient(),
    );
  }
}
