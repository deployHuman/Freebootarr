/**
 * Durable words for a grab and the send intent that created it.
 *
 * A state name is never a promise about the file system: `vanished` says the
 * client no longer holds the job, not that anything was deleted. No terminal
 * state deletes the record — a system that forgets its failures cannot be
 * tuned, and slots and history keep pointing at the row.
 *
 * `GrabStore` is deliberately narrow and free of SQL. The durable implementation
 * owns admission and settlement; the manager never needs to start a transaction.
 */

export const DOWNLOAD_STATES = [
  "sent",
  "queued",
  "downloading",
  "stalled",
  "paused",
  "finished",
  "failed",
  "vanished",
  "cleaned",
] as const;
export type DownloadState = (typeof DOWNLOAD_STATES)[number];

/** The state names as values, so code never spells a strict state inline. */
export const DOWNLOAD_STATE = {
  sent: "sent",
  queued: "queued",
  downloading: "downloading",
  stalled: "stalled",
  paused: "paused",
  finished: "finished",
  failed: "failed",
  vanished: "vanished",
  cleaned: "cleaned",
} as const satisfies Readonly<Record<DownloadState, DownloadState>>;

export function isDownloadState(value: unknown): value is DownloadState {
  return typeof value === "string" && (DOWNLOAD_STATES as readonly string[]).includes(value);
}

/** States after which the manager stops looking. The record stays. */
export const TERMINAL_DOWNLOAD_STATES = [
  DOWNLOAD_STATE.failed,
  DOWNLOAD_STATE.vanished,
  DOWNLOAD_STATE.cleaned,
] as const;
/** A finished release can be grabbed explicitly again; an in-flight one cannot. */
export const CLOSED_SEND_STATES = [...TERMINAL_DOWNLOAD_STATES, DOWNLOAD_STATE.finished] as const;

export function isClosedSendState(state: DownloadState): boolean {
  return (CLOSED_SEND_STATES as readonly DownloadState[]).includes(state);
}

export function isTerminalDownloadState(state: DownloadState): boolean {
  return (TERMINAL_DOWNLOAD_STATES as readonly string[]).includes(state);
}

/**
 * States that are not evidence of a download. A failed or vanished grab proves
 * nothing is (or was) in the client; every other state — queued through
 * cleaned — means a copy exists or existed.
 */
export const NOT_DOWNLOADED_GRAB_STATES = [
  DOWNLOAD_STATE.failed,
  DOWNLOAD_STATE.vanished,
] as const;

export function isDownloadedGrabState(state: DownloadState): boolean {
  return !(NOT_DOWNLOADED_GRAB_STATES as readonly string[]).includes(state);
}

export const SEND_INTENT_STATES = ["pending", "resolved", "abandoned"] as const;
export type SendIntentState = (typeof SEND_INTENT_STATES)[number];

export const SEND_INTENT_STATE = {
  pending: "pending",
  resolved: "resolved",
  abandoned: "abandoned",
} as const satisfies Readonly<Record<SendIntentState, SendIntentState>>;

export function isSendIntentState(value: unknown): value is SendIntentState {
  return typeof value === "string" && (SEND_INTENT_STATES as readonly string[]).includes(value);
}

/**
 * Written before the request leaves, because a timeout after the append is
 * indistinguishable from a refusal. It answers "did it land?" and pins the
 * release to one client while the answer is unknown.
 */
export interface SendIntent {
  readonly id: string;
  /** The grab this attempt belongs to. Missing only on legacy records. */
  readonly grabId?: string;
  readonly clientId: string;
  readonly releaseId: string;
  readonly link: string;
  readonly category: string | null;
  /** Correlation token carried in the add request, for a later lookup. */
  readonly marker: string;
  /** Client id when it was known in advance; often learned from the add. */
  readonly expectedId: string | null;
  readonly state: SendIntentState;
  readonly createdAt: number;
  readonly resolvedAt: number | null;
}

/** The read model does not need the link, marker or category. */
export type GrabSendAttempt = Pick<
  SendIntent,
  "id" | "clientId" | "expectedId" | "state" | "createdAt" | "resolvedAt"
>;

export interface GrabRecord {
  readonly id: string;
  readonly releaseId: string;
  /** Release title when the caller knew one; null for records older than this column. */
  readonly title?: string | null | undefined;
  /** Empty when no send was attempted (no client, or the release was already turned down). */
  readonly intentId: string;
  /** Empty when no client could take the release. */
  readonly clientId: string;
  readonly clientItemId: string | null;
  readonly state: DownloadState;
  readonly attempts: number;
  readonly lastSeenAt: number;
  readonly createdAt: number;
  readonly endReason: string | null;
  /**
   * The decision that approved this send, or null when none was recorded.
   *
   * Evidence, not a prerequisite: a manual grab is legitimate, so this is
   * nullable. It names a `decisions(id)` row, never a subject — what the
   * decision's subject key should be is a separate question.
   */
  readonly decisionId: number | null;
}

export interface GrabStore {
  saveGrab(grab: GrabRecord): Promise<void>;
  saveIntent(intent: SendIntent): Promise<void>;
  getGrab(id: string): Promise<GrabRecord | null>;
  getIntent(id: string): Promise<SendIntent | null>;
  listGrabs(): Promise<readonly GrabRecord[]>;
  listIntents(): Promise<readonly SendIntent[]>;
  /**
   * Intents whose outcome never came back.
   *
   * `reconcile` runs every thirty seconds and only acts on `pending` rows, but
   * read the whole table to find them; the table grows one row per send and is
   * never pruned. Optional so an older injected store keeps working.
   */
  listPendingIntents?(): Promise<readonly SendIntent[]>;
  /** How many intents each client has been given, for the rotation cursor. */
  countIntentsByClient?(): Promise<ReadonlyMap<string, number>>;
  /** The newest intent for one release/client pair that learned a client id. */
  latestIntentFor?(releaseId: string, clientId: string): Promise<SendIntent | null>;
  /** The grab an intent produced, terminal rows included; indexed when available. */
  findByIntent?(intentId: string): Promise<GrabRecord | null>;
  /**
   * The grabs the poller can still act on: every state but the terminal ones.
   *
   * A poll reads this every thirty seconds, so it is the difference between a
   * query over the queue and a read of the whole history on each tick. Optional
   * because older injected stores predate it; `listGrabs` remains the history
   * read for callers that genuinely need every row.
   */
  listActive?(): Promise<readonly GrabRecord[]>;
  /** Repository queries when available; older injected stores can fall back to their lists. */
  listQueue?(): Promise<readonly GrabRecord[]>;
  /**
   * The rows a download manager's queue should report.
   *
   * Finished and cleaned rows have left the queue; failed and vanished rows
   * have not — a client needs to see them to explain why nothing is arriving.
   * `listQueue` is the app's own open-send view and is narrower.
   */
  listReported?(): Promise<readonly GrabRecord[]>;
  listHistory?(limit?: number): Promise<GrabHistoryPage>;
  listSendChain?(grab: GrabRecord): Promise<readonly GrabSendAttempt[]>;
  /**
   * Reserve the release and make its grab/approval/intent durable before any
   * client call. Failover replaces only the pending intent just refused.
   */
  beginSend?(
    grab: GrabRecord,
    intent: SendIntent,
    refused?: SendIntent,
    quota?: GrabAdmissionQuota,
  ): Promise<SendAdmission>;
  /** Settles only a still-pending intent and writes its grab in the same transaction. */
  settleSend?(grab: GrabRecord, intent: SendIntent): Promise<boolean>;
}

export interface GrabHistoryPage {
  readonly grabs: readonly GrabRecord[];
  /** Counts describe all history, even when only a page of records was read. */
  readonly counts: Readonly<Partial<Record<DownloadState, number>>>;
}

export type SendAdmission =
  | { readonly accepted: true }
  | { readonly accepted: false; readonly existing: GrabRecord | null };

export interface GrabAdmissionQuota {
  readonly maxGrabs: number;
  readonly windowMs: number;
}

export class GrabQuotaError extends Error {
  readonly code = "rate-limited";
  readonly used: number;
  readonly limit: number;
  readonly windowMs: number;

  constructor(used: number, limit: number, windowMs: number) {
    super(`the grab quota is exhausted (${String(used)}/${String(limit)})`);
    this.name = "GrabQuotaError";
    this.used = used;
    this.limit = limit;
    this.windowMs = windowMs;
  }
}

export function enforceGrabQuota(
  quota: GrabAdmissionQuota | undefined,
  createdAt: number,
  countSince: (since: number) => number,
): void {
  if (quota === undefined) return;
  if (!Number.isSafeInteger(quota.maxGrabs) || quota.maxGrabs < 1 ||
    !Number.isSafeInteger(quota.windowMs) || quota.windowMs < 1) {
    throw new TypeError("an active grab quota needs a positive integer count and window");
  }
  const used = countSince(Math.max(0, createdAt - quota.windowMs));
  if (used >= quota.maxGrabs) throw new GrabQuotaError(used, quota.maxGrabs, quota.windowMs);
}

/** Compatibility for in-memory/legacy ports; SQLite checks the same keys in its transaction. */
export function blockingSend(
  releaseId: string,
  grabs: readonly GrabRecord[],
  intents: readonly SendIntent[],
  exceptIntentId?: string,
): SendAdmission {
  const pending = intents.find((intent) => intent.releaseId === releaseId &&
    intent.state === SEND_INTENT_STATE.pending && intent.id !== exceptIntentId);
  if (pending !== undefined) {
    const owners = intentOwners(pending, grabs);
    const owner = owners.length === 1 ? owners[0] : undefined;
    return { accepted: false, existing: owner === undefined ? null : { ...owner } };
  }
  const active = grabs.find((grab) => grab.releaseId === releaseId && grab.clientItemId !== null &&
    !isClosedSendState(grab.state));
  return active === undefined ? { accepted: true } : { accepted: false, existing: { ...active } };
}

function intentOwners(intent: SendIntent, grabs: readonly GrabRecord[]): GrabRecord[] {
  return grabs.filter((grab) => intent.grabId === undefined
    ? grab.intentId === intent.id
    : grab.id === intent.grabId);
}

/**
 * The test store, and the shape a SQLite store must reproduce.
 *
 * Records are copied in and out: a caller that mutates a returned object must
 * not corrupt the store, because the manager's own rule is "build a new
 * record, save it" rather than edit in place.
 */
export class MemoryGrabStore implements GrabStore {
  private readonly grabs = new Map<string, GrabRecord>();
  private readonly intents = new Map<string, SendIntent>();

  async saveGrab(grab: GrabRecord): Promise<void> {
    this.grabs.set(grab.id, { ...grab });
  }

  async saveIntent(intent: SendIntent): Promise<void> {
    const previousOwner = this.intents.get(intent.id)?.grabId;
    this.intents.set(intent.id, {
      ...intent,
      ...(previousOwner === undefined ? {} : { grabId: previousOwner }),
    });
  }

  async beginSend(
    grab: GrabRecord,
    intent: SendIntent,
    refused?: SendIntent,
    quota?: GrabAdmissionQuota,
  ): Promise<SendAdmission> {
    const admission = blockingSend(grab.releaseId, [...this.grabs.values()], [...this.intents.values()], refused?.id);
    if (!admission.accepted) return admission;
    if (refused !== undefined) {
      if (this.intents.get(refused.id)?.state !== SEND_INTENT_STATE.pending ||
        this.grabs.get(grab.id)?.intentId !== refused.id) {
        return { accepted: false, existing: await this.getGrab(grab.id) };
      }
      this.intents.set(refused.id, { ...refused, grabId: grab.id });
    } else {
      enforceGrabQuota(quota, grab.createdAt, (since) =>
        [...this.grabs.values()].filter((record) => record.createdAt >= since).length);
    }
    this.grabs.set(grab.id, { ...grab });
    this.intents.set(intent.id, { ...intent, grabId: grab.id });
    return admission;
  }

  async settleSend(grab: GrabRecord, intent: SendIntent): Promise<boolean> {
    const pending = this.intents.get(intent.id);
    if (pending?.state !== SEND_INTENT_STATE.pending ||
      (pending.grabId !== undefined && pending.grabId !== grab.id)) return false;
    const owners = intentOwners(pending, [...this.grabs.values()]);
    const owner = owners[0];
    if (owners.length > 1 || (owner !== undefined &&
      (owner.id !== grab.id || owner.intentId !== intent.id || owner.decisionId !== grab.decisionId))) {
      return false;
    }
    this.grabs.set(grab.id, { ...grab });
    this.intents.set(intent.id, { ...intent, grabId: grab.id });
    return true;
  }

  async getGrab(id: string): Promise<GrabRecord | null> {
    const grab = this.grabs.get(id);
    return grab === undefined ? null : { ...grab };
  }

  async getIntent(id: string): Promise<SendIntent | null> {
    const intent = this.intents.get(id);
    return intent === undefined ? null : { ...intent };
  }

  async listGrabs(): Promise<readonly GrabRecord[]> {
    return [...this.grabs.values()].map((grab) => ({ ...grab }));
  }

  async listActive(): Promise<readonly GrabRecord[]> {
    return [...this.grabs.values()]
      .filter((grab) => !isTerminalDownloadState(grab.state))
      .map((grab) => ({ ...grab }));
  }

  async listQueue(): Promise<readonly GrabRecord[]> {
    return [...this.grabs.values()]
      .filter((grab) => !isClosedSendState(grab.state))
      .map((grab) => ({ ...grab }));
  }

  async listReported(): Promise<readonly GrabRecord[]> {
    return [...this.grabs.values()]
      .filter(
        (grab) =>
          grab.state !== DOWNLOAD_STATE.finished && grab.state !== DOWNLOAD_STATE.cleaned,
      )
      .map((grab) => ({ ...grab }));
  }

  async listIntents(): Promise<readonly SendIntent[]> {
    return [...this.intents.values()].map((intent) => ({ ...intent }));
  }

  async listPendingIntents(): Promise<readonly SendIntent[]> {
    return [...this.intents.values()]
      .filter((intent) => intent.state === SEND_INTENT_STATE.pending)
      .map((intent) => ({ ...intent }));
  }

  async countIntentsByClient(): Promise<ReadonlyMap<string, number>> {
    const counts = new Map<string, number>();
    for (const intent of this.intents.values()) {
      counts.set(intent.clientId, (counts.get(intent.clientId) ?? 0) + 1);
    }
    return counts;
  }

  async latestIntentFor(releaseId: string, clientId: string): Promise<SendIntent | null> {
    let latest: SendIntent | null = null;
    for (const intent of this.intents.values()) {
      if (intent.releaseId !== releaseId || intent.clientId !== clientId) continue;
      if (intent.expectedId === null) continue;
      if (latest === null || intent.createdAt >= latest.createdAt) latest = intent;
    }
    return latest === null ? null : { ...latest };
  }

  async findByIntent(intentId: string): Promise<GrabRecord | null> {
    let latest: GrabRecord | null = null;
    for (const grab of this.grabs.values()) {
      if (grab.intentId !== intentId) continue;
      if (latest === null || grab.createdAt >= latest.createdAt) latest = grab;
    }
    return latest === null ? null : { ...latest };
  }
}
