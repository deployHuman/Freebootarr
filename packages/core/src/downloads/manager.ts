/**
 * The grab lifecycle above the client adapters.
 *
 * Everything that must be identical across clients lives here: which client
 * takes a release, how a send is made durable before it leaves, when a refusal
 * may fail over, when a stall becomes a failure, and when a release may be
 * sent again. Adapters only translate transport into the five client words.
 *
 * No SQL: state survives through `GrabStore`, so a SQLite store can replace
 * `MemoryGrabStore` without any logic in this file changing.
 */

import type { DownloadClient } from "../clients/types.js";
import { CONFIG } from "../config/index.js";
import type { DownloadProtocol } from "../domain.js";
import type { Logger } from "../logs/logger.js";
import { loggerFor } from "../logs/root.js";
import { MS_PER_MINUTE } from "../time.js";
import { GrabJournal } from "./grab/journal.js";
import { GrabObserver, type ObserveResult } from "./grab/observer.js";
import { GrabPolicy } from "./grab/policy.js";
import { GrabReconciler, type ReconcileOutcome } from "./grab/reconciler.js";
import { GrabManagerRuntime } from "./grab/runtime.js";
import { GrabSender, type GrabRequest } from "./grab/sender.js";
import { resolveStallPolicy, type StallPolicy } from "./machine.js";
import type { GrabRecord, GrabStore } from "./types.js";

export {
  DEFINITE_REFUSAL_KINDS,
  PendingSendError,
  isDefiniteRefusal,
  isUnknownOutcome,
  markUnknownOutcome,
} from "./grab/outcome.js";
export { GrabManagerRuntime };
export type { GrabRequest, ObserveResult, ReconcileOutcome };

const DEFAULT_GRACE_MS = 10 * MS_PER_MINUTE;

export interface GrabManagerOptions {
  readonly clients: readonly DownloadClient[];
  readonly store: GrabStore;
  /** Share observations and cooldowns across managers built for the same store. */
  readonly runtime?: GrabManagerRuntime;
  readonly now?: () => number;
  /** Injected so any retry spacing is observable without real time passing. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** A grab tries at most this many sends. Default five. */
  readonly attemptsPerGrab?: number;
  /** A definite refusal may try the next same-protocol client. Default true. */
  readonly failover?: boolean;
  readonly protocolOf: (releaseId: string) => DownloadProtocol;
  readonly categoryFor?: (releaseId: string) => string | undefined;
  /** How long a pending intent may be unproven before reconcile looks. Default ten minutes. */
  readonly graceMs?: number;
  readonly stallPolicy?: StallPolicy;
  /** Pause between failover sends; zero by default, so nothing waits on real time. */
  readonly retrySpacingMs?: number;
  /**
   * Absent reads before a job is called removed, and how long they must span.
   * A client restart or a transient empty listing must not read as a deletion.
   */
  readonly vanishAfterMisses?: number;
  readonly vanishGraceMs?: number;
  /** A just-sent job gets a shorter grace: the client may not list it yet. */
  readonly sentGraceMs?: number;
  /** Injectable so a test can pass `NOOP_LOGGER`; defaults to the process root. */
  readonly logger?: Logger;
}

export class GrabManager {
  private readonly clock: () => number;
  private readonly journal: GrabJournal;
  private readonly policy: GrabPolicy;
  private readonly sender: GrabSender;
  private readonly observer: GrabObserver;
  private readonly reconciler: GrabReconciler;

  constructor(options: GrabManagerOptions) {
    const clients = [...options.clients];
    const store = options.store;
    const runtime = options.runtime ?? new GrabManagerRuntime();
    const clock = options.now ?? Date.now;
    const sleep = options.sleep ?? (() => Promise.resolve());
    const attemptsPerGrab = Math.max(1, Math.floor(options.attemptsPerGrab ?? 5));
    const failover = options.failover ?? true;
    const protocolOf = options.protocolOf;
    const categoryFor = options.categoryFor ?? (() => undefined);
    const graceMs = Math.max(0, options.graceMs ?? DEFAULT_GRACE_MS);
    const stallPolicy = resolveStallPolicy(options.stallPolicy);
    const retrySpacingMs = Math.max(0, options.retrySpacingMs ?? 0);

    const missCount = options.vanishAfterMisses ?? CONFIG.grab.absentMisses.default;
    if (!Number.isInteger(missCount) || missCount < 1) {
      throw new TypeError("vanishAfterMisses must be at least 1");
    }
    const vanishAfterMisses = missCount;
    const vanishGraceMs = Math.max(
      0,
      options.vanishGraceMs ?? CONFIG.grab.vanishGraceMs.default,
    );
    const sentGraceMs = Math.max(0, options.sentGraceMs ?? CONFIG.grab.sentGraceMs.default);
    const logger = options.logger ?? loggerFor("downloads.manager");

    this.clock = clock;
    this.journal = new GrabJournal(store);
    this.policy = new GrabPolicy(runtime, clock);
    this.sender = new GrabSender({
      clients,
      journal: this.journal,
      policy: this.policy,
      clock,
      sleep,
      attemptsPerGrab,
      failover,
      protocolOf,
      categoryFor,
      retrySpacingMs,
      logger,
    });
    this.observer = new GrabObserver({
      clients,
      journal: this.journal,
      policy: this.policy,
      logger,
      stallPolicy,
      vanishAfterMisses,
      vanishGraceMs,
      sentGraceMs,
    });
    this.reconciler = new GrabReconciler({
      clients,
      journal: this.journal,
      policy: this.policy,
      logger,
      graceMs,
    });
  }

  /**
   * Picks a client, makes the send durable, then sends.
   *
   * The grab and its intent are linked before `add()`, so a restart can find
   * the original approval even if the client accepted but never answered.
   */
  async grab(request: GrabRequest): Promise<GrabRecord> {
    return this.sender.grab(request);
  }

  /**
   * Settles intents whose outcome never came back, before anything is resent.
   *
   * Found by id, then by marker or hash in the listing: adopting the existing
   * job is what makes a timeout harmless. Not found means the release was not
   * turned down — it never arrived, and may be tried again later.
   */
  async reconcile(at: number = this.clock()): Promise<readonly ReconcileOutcome[]> {
    return this.reconciler.reconcile(at);
  }

  /** Applies the state machine to every non-terminal grab the client can describe. */
  async observe(at: number = this.clock()): Promise<readonly ObserveResult[]> {
    return this.observer.observe(at);
  }

  /** Non-terminal grabs, newest history included. */
  async active(): Promise<readonly GrabRecord[]> {
    return this.journal.activeGrabs();
  }

  /**
   * Turns a release down once. A bad link or a missing hash is not a client
   * failure, so it gets no retry: every retry would fail the same way.
   */
  async releaseFailed(releaseId: string): Promise<{ turnedDown: boolean }> {
    return this.policy.releaseFailed(releaseId);
  }

  /** Consecutive stall failures for a release; zero after a finish. */
  stallStreakFor(releaseId: string): number {
    return this.policy.stallStreakFor(releaseId);
  }

  /** When the release may next be sent, or null when it is not waiting. */
  nextSendAt(releaseId: string): number | null {
    return this.policy.nextSendAt(releaseId);
  }
}
