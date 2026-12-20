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

import { randomUUID } from "node:crypto";

import {
  ClientError,
  type AddResult,
  type ClientErrorKind,
  type ClientItem,
  type DownloadClient,
} from "../clients/types.js";
import { CONFIG } from "../config/index.js";
import type { DownloadProtocol } from "../domain.js";
import type { Logger } from "../logs/logger.js";
import { loggerFor } from "../logs/root.js";
import { MS_PER_DAY, MS_PER_MINUTE } from "../time.js";
import { base32ToHex } from "../torrent/hash.js";
import { GRAB_END_REASON, sendRefusedReason } from "./end-reason.js";
import {
  ABSENT_OBSERVATION,
  UNREACHABLE_OBSERVATION,
  resolveStallPolicy,
  retryDelayDays,
  transition,
  type ClientObservation,
  type StallPolicy,
} from "./machine.js";
import {
  blockingSend,
  enforceGrabQuota,
  isTerminalDownloadState,
  type DownloadState,
  type GrabAdmissionQuota,
  type GrabRecord,
  type GrabStore,
  type SendAdmission,
  type SendIntent,
} from "./types.js";

const DEFAULT_GRACE_MS = 10 * MS_PER_MINUTE;
const MARKER_PREFIX = "freebootarr-";
/** A live add can take longer than grace; it is not an interrupted send. */
const outboundGrabs = new Set<string>();

const MAY_HAVE_LANDED: symbol = Symbol.for("freebootarr.downloads.mayHaveLanded");

/**
 * Marks an add() failure as "the request may have reached the client".
 *
 * An adapter sets `ClientError.mayHaveLanded` itself when it knows the request
 * was sent; this helper exists for callers and tests that construct the error
 * directly. The two outcomes need opposite reactions — a refusal may fail over,
 * an unknown outcome must not.
 */
export function markUnknownOutcome<T extends ClientError>(error: T): T {
  Object.defineProperty(error, MAY_HAVE_LANDED, {
    value: true,
    enumerable: false,
    configurable: true,
  });
  return error;
}

export function isUnknownOutcome(error: unknown): boolean {
  if (!ClientError.is(error) || error.kind !== "unavailable") return false;
  if (error.mayHaveLanded) return true;
  const probe = error as unknown as Record<symbol, unknown>;
  return probe[MAY_HAVE_LANDED] === true;
}

/**
 * A refusal the client definitely made, so nothing landed and another client
 * may take the release. `rate-limited` is absent on purpose: a throttle says
 * nothing about whether the job was accepted, so it is treated as unknown and
 * left to reconcile.
 */
export const DEFINITE_REFUSAL_KINDS: readonly ClientErrorKind[] = Object.freeze([
  "auth",
  "unavailable",
  "rejected",
  "no-category",
  "unsupported",
]);

export function isDefiniteRefusal(error: unknown): error is ClientError {
  if (!ClientError.is(error)) return false;
  if (isUnknownOutcome(error)) return false;
  return DEFINITE_REFUSAL_KINDS.includes(error.kind);
}

/** An older pending send has no safely identifiable grab to return. */
export class PendingSendError extends Error {
  readonly code = "previous-send-pending";

  constructor() {
    super("a previous send is still awaiting reconciliation; no new download was sent");
    this.name = "PendingSendError";
  }
}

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

export interface ObserveResult {
  readonly grab: GrabRecord;
  readonly reason: string | null;
}

export interface ReconcileOutcome {
  readonly intentId: string;
  readonly grabId: string | null;
  readonly outcome: "adopted" | "abandoned" | "unreachable";
  readonly clientItemId: string | null;
}

interface RestingEntry {
  readonly failures: number;
  readonly until: number;
}

interface ProgressMark {
  readonly progress: number | null;
  readonly at: number;
  readonly elapsedMs: number;
}

/**
 * Process-local policy signals, not admission or proof of what a client did.
 * Reuse this state while rebuilding managers with fresh adapters and settings.
 */
export class GrabManagerRuntime {
  readonly resting = new Map<string, RestingEntry>();
  readonly turnedDown = new Set<string>();
  readonly stallRetries = new Map<string, { streak: number; retryAt: number }>();
  readonly progressMarks = new Map<string, ProgressMark>();
  readonly absentStreaks = new Map<string, { misses: number; since: number }>();
}

function hashFromLink(link: string): string | null {
  const match = /urn:btih:([a-z0-9]+)/i.exec(link);
  if (match === null || match[1] === undefined) return null;
  const value = match[1].toLowerCase();
  if (value.length === 40) return value;
  return base32ToHex(value) ?? value;
}

/**
 * Identity is an id, never a title. These are the id-shaped facts a manager
 * may compare without knowing a client's quirks: a known id, a marker it
 * planted, the link it sent, or the info hash inside it.
 */
function matchesIntent(item: ClientItem, intent: SendIntent): boolean {
  if (intent.expectedId !== null && item.id === intent.expectedId) return true;
  if (item.id === intent.marker || item.name === intent.marker) return true;
  if (item.name === intent.link) return true;
  // A URL add leaves no hash behind, so the tag the manager planted is the
  // only correlation a client can report back.
  if (item.tags.includes(intent.marker)) return true;
  if (item.detail !== null && item.detail.includes(intent.marker)) return true;

  const hash = hashFromLink(intent.link);
  if (hash !== null) {
    if (item.id.toLowerCase() === hash) return true;
    if (item.name.toLowerCase().includes(hash)) return true;
  }
  return false;
}

export class GrabManager {
  private readonly clients: readonly DownloadClient[];
  private readonly store: GrabStore;
  private readonly runtime: GrabManagerRuntime;
  private readonly clock: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly attemptsPerGrab: number;
  private readonly failover: boolean;
  private readonly protocolOf: (releaseId: string) => DownloadProtocol;
  private readonly categoryFor: (releaseId: string) => string | undefined;
  private readonly graceMs: number;
  private readonly stallPolicy: Required<StallPolicy>;
  private readonly retrySpacingMs: number;
  private readonly vanishAfterMisses: number;
  private readonly vanishGraceMs: number;
  private readonly sentGraceMs: number;
  private readonly logger: Logger;

  constructor(options: GrabManagerOptions) {
    this.clients = [...options.clients];
    this.store = options.store;
    this.runtime = options.runtime ?? new GrabManagerRuntime();
    this.clock = options.now ?? Date.now;
    this.sleep = options.sleep ?? (() => Promise.resolve());
    this.attemptsPerGrab = Math.max(1, Math.floor(options.attemptsPerGrab ?? 5));
    this.failover = options.failover ?? true;
    this.protocolOf = options.protocolOf;
    this.categoryFor = options.categoryFor ?? (() => undefined);
    this.graceMs = Math.max(0, options.graceMs ?? DEFAULT_GRACE_MS);
    this.stallPolicy = resolveStallPolicy(options.stallPolicy);
    this.retrySpacingMs = Math.max(0, options.retrySpacingMs ?? 0);

    const missCount = options.vanishAfterMisses ?? CONFIG.grab.absentMisses.default;
    if (!Number.isInteger(missCount) || missCount < 1) {
      throw new TypeError("vanishAfterMisses must be at least 1");
    }
    this.vanishAfterMisses = missCount;
    this.vanishGraceMs = Math.max(
      0,
      options.vanishGraceMs ?? CONFIG.grab.vanishGraceMs.default,
    );
    this.sentGraceMs = Math.max(0, options.sentGraceMs ?? CONFIG.grab.sentGraceMs.default);
    this.logger = options.logger ?? loggerFor("downloads.manager");
  }

  /**
   * Picks a client, makes the send durable, then sends.
   *
   * The grab and its intent are linked before `add()`, so a restart can find
   * the original approval even if the client accepted but never answered.
   */
  async grab(request: GrabRequest): Promise<GrabRecord> {
    const { releaseId, link, decisionId } = request;
    const at = this.clock();


    if (this.runtime.turnedDown.has(releaseId)) {
      return this.persist(
        this.newGrab({
          releaseId, decisionId, title: request.title, at, state: "failed", endReason: GRAB_END_REASON.turnedDown,
        }),
      );
    }

    const retryAt = this.nextSendAt(releaseId);
    if (retryAt !== null && retryAt > at) {
      // Never blind-retry after a stall: the next send waits out the streak.
      return this.persist(
        this.newGrab({
          releaseId, decisionId, title: request.title, at, state: "paused", endReason: GRAB_END_REASON.retryWait,
        }),
      );
    }

    const protocol = this.protocolOf(releaseId);
    const candidates = await this.candidates(protocol, request.preferredClientId, at);
    if (candidates.length === 0) {
      const anyOfProtocol = this.clients.some((client) => client.protocol === protocol);
      return this.persist(
        this.newGrab({
          releaseId,
          decisionId,
          title: request.title,
          at,
          state: "paused",
          endReason: anyOfProtocol ? GRAB_END_REASON.clientsResting : GRAB_END_REASON.needsADecision,
        }),
      );
    }

    const record = this.newGrab({
      releaseId, decisionId, title: request.title, at, state: "queued",
    });
    outboundGrabs.add(record.id);
    try {
      return await this.sendToCandidates(
        record,
        link,
        candidates,
        request.quota,
        request.category,
        request.title,
        request.payload,
      );
    } finally {
      outboundGrabs.delete(record.id);
    }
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
      if (this.isResting(client.id, this.clock())) continue;
      if (record.attempts > 0 && this.retrySpacingMs > 0) await this.sleep(this.retrySpacingMs);

      const intent: SendIntent = {
        id: this.newId("intent"),
        grabId: record.id,
        clientId: client.id,
        releaseId,
        link,
        category,
        marker: `${MARKER_PREFIX}${randomUUID()}`,
        expectedId: await this.expectedIdFor(releaseId, client.id),
        state: "pending",
        createdAt: this.clock(),
        resolvedAt: null,
      };
      const next: GrabRecord = {
        ...record, intentId: intent.id, clientId: client.id, attempts: record.attempts + 1,
      };
      // The old intent remains the claim until its definite refusal and the
      // next pending intent can be written together. There is no gap for a
      // concurrent request to claim the release between failover attempts.
      const admission = await this.beginSend(next, intent, refused?.intent, quota);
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
          this.markResting(client.id);
          refused = {
            intent: { ...intent, state: "abandoned", resolvedAt: this.clock() },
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
        return this.persist({ ...record, state: "sent" });
      }

      const resolved: SendIntent = {
        ...intent,
        state: "resolved",
        expectedId: result.id,
        resolvedAt: this.clock(),
      };
      const sent = await this.finishSend({
        ...record,
        clientItemId: result.id,
        state: "sent",
      }, resolved);
      this.runtime.resting.delete(client.id);
      this.runtime.progressMarks.set(sent.id, { progress: null, at: this.clock(), elapsedMs: 0 });
      this.logger.info("grab sent", { releaseId, clientId: client.id, attempts: sent.attempts });
      return sent;
    }

    const failed: GrabRecord = {
      ...record,
      state: "failed",
      endReason: refused === undefined ? GRAB_END_REASON.sendFailed : sendRefusedReason(refused.kind),
    };
    this.logger.warn("no client could take the release", { releaseId, kind: refused?.kind });
    return refused === undefined ? this.persist(failed) : this.finishSend(failed, refused.intent);
  }

  /**
   * Settles intents whose outcome never came back, before anything is resent.
   *
   * Found by id, then by marker or hash in the listing: adopting the existing
   * job is what makes a timeout harmless. Not found means the release was not
   * turned down — it never arrived, and may be tried again later.
   */
  async reconcile(at: number = this.clock()): Promise<readonly ReconcileOutcome[]> {
    const outcomes: ReconcileOutcome[] = [];
    const intents = this.store.listPendingIntents === undefined
      ? (await this.store.listIntents()).filter((intent) => intent.state === "pending")
      : await this.store.listPendingIntents();

    for (const intent of intents) {
      if (intent.grabId !== undefined && outboundGrabs.has(intent.grabId)) continue;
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
      if (settled !== null) outcomes.push(settled);
    }

    return outcomes;
  }

  /** Applies the state machine to every non-terminal grab the client can describe. */
  async observe(at: number = this.clock()): Promise<readonly ObserveResult[]> {
    const results: ObserveResult[] = [];

    for (const grab of await this.activeGrabs()) {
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
          const streak = this.runtime.absentStreaks.get(grab.id) ?? { misses: 0, since: at };
          streak.misses += 1;
          this.runtime.absentStreaks.set(grab.id, streak);

          const requiredGrace = grab.state === "sent" ? this.sentGraceMs : this.vanishGraceMs;
          const confirmed =
            streak.misses >= this.vanishAfterMisses && at - streak.since >= requiredGrace;
          // Until it is confirmed, treat the read like an unreachable client:
          // the state holds and the stall clock freezes.
          observation = confirmed ? ABSENT_OBSERVATION : UNREACHABLE_OBSERVATION;
        } else {
          this.runtime.absentStreaks.delete(grab.id);
          observation = { present: true, state: item.state, progress: item.progress };
          seenAt = at;
        }
      } catch (error) {
        // Not logged at warn: a client that is down produces this once per
        // grab per poll. The message still names what the bound refused
        // (`too-large`, `auth`) when the read failed for that reason.
        this.logger.debug("download client read failed", {
          grabId: grab.id,
          clientId: grab.clientId,
          message: error instanceof Error ? error.message : String(error),
        });
        reachable = false;
        observation = UNREACHABLE_OBSERVATION;
      }

      const elapsedMs = this.elapsedSinceProgress(grab.id, observation, reachable, at);
      const { next, reason } = transition(grab.state, observation, this.stallPolicy, elapsedMs);

      let updated: GrabRecord = {
        ...grab,
        state: next,
        lastSeenAt: seenAt ?? grab.lastSeenAt,
      };
      if (isTerminalDownloadState(next)) {
        // Nothing will observe this grab again, so every per-grab mark goes
        // with it: a manager that keeps one entry per grab ever seen grows
        // without bound, and the history is in the store, not in these maps.
        this.runtime.progressMarks.delete(grab.id);
        this.runtime.absentStreaks.delete(grab.id);
        // Release-scoped policy state. A stall ending is the exception: the
        // streak recorded below is exactly what the next send waits on, and
        // `noteStallFailure` writes it after this block. Every other ending
        // clears it, because the next attempt of the release starts a new
        // streak rather than continuing an old one.
        if (!(next === "failed" && reason === GRAB_END_REASON.stalledTooLong)) {
          this.runtime.stallRetries.delete(grab.releaseId);
        }
        // A release turned down for one bad link stays turned down for as long
        // as its grab is in flight; once that grab has ended, the next attempt
        // re-validates the link instead of carrying the set for ever.
        this.runtime.turnedDown.delete(grab.releaseId);
        // The reason is what a person reads later; the state alone is too coarse.
        updated = { ...updated, endReason: reason ?? next };
      }
      if (next === "finished") {
        // A finish clears the stall streak, so the next send is immediate.
        this.runtime.stallRetries.delete(grab.releaseId);
      }
      if (next === "failed" && reason === GRAB_END_REASON.stalledTooLong) {
        this.noteStallFailure(grab.releaseId, at);
      }

      await this.store.saveGrab(updated);
      if (next === "finished") {
        this.logger.info("download finished", { grabId: updated.id, releaseId: updated.releaseId });
      }
      // Only the crossing into `stalled` is news; every later poll repeats
      // the same observation and would bury the transition.
      if (next === "stalled" && grab.state !== "stalled") {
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

  /** Non-terminal grabs, newest history included. */
  async active(): Promise<readonly GrabRecord[]> {
    return this.activeGrabs();
  }

  /**
   * The grabs the poller can act on, through the bounded read when the store
   * has one. The fallback keeps an older injected store working; it is the
   * memory read, so it is the same answer, not a different one.
   */
  private async activeGrabs(): Promise<readonly GrabRecord[]> {
    if (this.store.listActive !== undefined) return this.store.listActive();
    const grabs = await this.store.listGrabs();
    return grabs.filter((grab) => !isTerminalDownloadState(grab.state));
  }

  /**
   * Turns a release down once. A bad link or a missing hash is not a client
   * failure, so it gets no retry: every retry would fail the same way.
   */
  async releaseFailed(releaseId: string): Promise<{ turnedDown: boolean }> {
    if (this.runtime.turnedDown.has(releaseId)) return { turnedDown: false };
    this.runtime.turnedDown.add(releaseId);
    return { turnedDown: true };
  }

  /** Consecutive stall failures for a release; zero after a finish. */
  stallStreakFor(releaseId: string): number {
    return this.runtime.stallRetries.get(releaseId)?.streak ?? 0;
  }

  /** When the release may next be sent, or null when it is not waiting. */
  nextSendAt(releaseId: string): number | null {
    return this.runtime.stallRetries.get(releaseId)?.retryAt ?? null;
  }

  private async candidates(
    protocol: DownloadProtocol,
    preferredClientId: string | undefined,
    at: number,
  ): Promise<readonly DownloadClient[]> {
    const sameProtocol = this.clients.filter(
      (client) => client.protocol === protocol && !this.isResting(client.id, at),
    );
    if (sameProtocol.length === 0) return [];

    // Equal priority rotates by a cursor derived from the intents already
    // recorded: the store is the only durable place, and every send leaves an
    // intent, so no extra cursor API is needed.
    const ids = new Set(sameProtocol.map((client) => client.id));
    // Only a count is needed for the cursor. Reading every intent to count the
    // same-client ones made each send allocate the whole history.
    const counted: ReadonlyMap<string, number> =
      this.store.countIntentsByClient === undefined
        ? await (async () => {
            const counts = new Map<string, number>();
            for (const intent of await this.store.listIntents()) {
              counts.set(intent.clientId, (counts.get(intent.clientId) ?? 0) + 1);
            }
            return counts;
          })()
        : await this.store.countIntentsByClient();
    const offset =
      [...ids].reduce((total, id) => total + (counted.get(id) ?? 0), 0) %
      sameProtocol.length;
    let ordered = [...sameProtocol.slice(offset), ...sameProtocol.slice(0, offset)];

    if (preferredClientId !== undefined) {
      const preferred = ordered.find((client) => client.id === preferredClientId);
      if (preferred !== undefined) {
        ordered = [preferred, ...ordered.filter((client) => client !== preferred)];
      }
    }
    return ordered;
  }

  private async expectedIdFor(releaseId: string, clientId: string): Promise<string | null> {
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
    const existing = await this.findGrabByIntent(intent);
    const state = item === null ? "failed" : "sent";
    const endReason = item === null ? GRAB_END_REASON.neverArrived : null;
    const clientItemId = item?.id ?? null;
    const original = existing ?? this.newGrab({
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
    const settled = await this.settleSend(grab, {
      ...intent,
      grabId: grab.id,
      state: item === null ? "abandoned" : "resolved",
      expectedId: item?.id ?? intent.expectedId,
      resolvedAt: at,
    });
    if (!settled) return null;
    if (item === null) {
      this.logger.warn("intent abandoned, never arrived", { intentId: intent.id, releaseId: intent.releaseId });
    } else {
      this.runtime.progressMarks.set(grab.id, { progress: item.progress, at, elapsedMs: 0 });
    }
    return {
      intentId: intent.id, grabId: grab.id, outcome: item === null ? "abandoned" : "adopted", clientItemId,
    };
  }

  private async findGrabByIntent(intent: SendIntent): Promise<GrabRecord | null> {
    if (intent.grabId !== undefined) return this.store.getGrab(intent.grabId);
    // The store answers the question directly when it can. Falling back to the
    // whole ledger is deliberate: a terminal grab must still be adoptable when
    // its intent was never linked, and the active set would hide it.
    if (this.store.findByIntent !== undefined) return this.store.findByIntent(intent.id);
    const owners = (await this.store.listGrabs()).filter((grab) => grab.intentId === intent.id);
    return owners.length === 1 ? owners[0] ?? null : null;
  }

  private async beginSend(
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
        (candidate) => candidate.id === refused.id && candidate.state === "pending",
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

  private async settleSend(grab: GrabRecord, intent: SendIntent): Promise<boolean> {
    if (this.store.settleSend !== undefined) return this.store.settleSend(grab, intent);
    const pending = await this.store.getIntent(intent.id);
    if (pending?.state !== "pending" ||
      (pending.grabId !== undefined && pending.grabId !== grab.id)) return false;
    await this.store.saveGrab(grab);
    await this.store.saveIntent(intent);
    return true;
  }

  private async finishSend(grab: GrabRecord, intent: SendIntent): Promise<GrabRecord> {
    if (await this.settleSend(grab, intent)) return grab;
    const current = await this.store.getGrab(grab.id);
    if (current === null) throw new PendingSendError();
    return current;
  }

  private noteStallFailure(releaseId: string, at: number): void {
    const streak = this.stallStreakFor(releaseId) + 1;
    this.runtime.stallRetries.set(releaseId, { streak, retryAt: at + retryDelayDays(streak) * MS_PER_DAY });
  }

  /**
   * Time without a progress rise, with the clock frozen while the client
   * cannot answer: time we were asleep or disconnected must never fail a
   * healthy download.
   */
  private elapsedSinceProgress(
    grabId: string,
    observation: ClientObservation,
    reachable: boolean,
    at: number,
  ): number {
    const mark = this.runtime.progressMarks.get(grabId);

    // Time spent not downloading is not evidence of a stall: a paused or
    // queued job resumes with its clock where it left off.
    const idle = observation.state === "paused" || observation.state === "queued";
    if (!reachable || idle) {
      if (mark !== undefined) this.runtime.progressMarks.set(grabId, { ...mark, at });
      return mark?.elapsedMs ?? 0;
    }
    if (mark === undefined) {
      this.runtime.progressMarks.set(grabId, { progress: observation.progress, at, elapsedMs: 0 });
      return 0;
    }

    const advanced =
      observation.progress !== null &&
      (mark.progress === null || observation.progress > mark.progress);
    if (advanced) {
      this.runtime.progressMarks.set(grabId, { progress: observation.progress, at, elapsedMs: 0 });
      return 0;
    }

    const elapsedMs = mark.elapsedMs + Math.max(0, at - mark.at);
    this.runtime.progressMarks.set(grabId, {
      progress: observation.progress ?? mark.progress,
      at,
      elapsedMs,
    });
    return elapsedMs;
  }

  private markResting(clientId: string): void {
    const failures = (this.runtime.resting.get(clientId)?.failures ?? 0) + 1;
    const backoff = Math.min(
      CONFIG.grab.restBaseMs.default * 2 ** (failures - 1),
      CONFIG.grab.restMaxMs.default,
    );
    this.runtime.resting.set(clientId, { failures, until: this.clock() + backoff });
  }

  private isResting(clientId: string, at: number): boolean {
    const entry = this.runtime.resting.get(clientId);
    return entry !== undefined && entry.until > at;
  }

  private newGrab(input: {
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

  private newId(prefix: string): string {
    return `${prefix}-${randomUUID()}`;
  }

  private async persist(record: GrabRecord): Promise<GrabRecord> {
    await this.store.saveGrab(record);
    return record;
  }
}
