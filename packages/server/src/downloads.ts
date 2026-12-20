/**
 * Download queue, grab history and the per-grab attempt chain.
 *
 * A router module, not part of `app.ts`: `handleDownloads` returns true when it
 * handled the request and false otherwise.
 *
 * Both lists are read models over the one place the manager records a grab: its
 * `GrabStore`. There is no second source of truth to reconcile against — the
 * event stream records decisions, settings and plugin lifecycle, not sends, and
 * the manager's log lines are diagnostics that retention may prune. A queue
 * rebuilt from logs would vanish when the log rotated.
 *
 * These routes never poll a client. The state shown is the last one the manager
 * recorded, with the age of the record and the time since the client last
 * answered. That is deliberate: probing the client from a GET would make a slow
 * or unreachable client slow or blank the queue, and an unreachable client must
 * leave its grab visible with the state it had rather than remove it.
 *
 * A `GrabRecord` carries the decision that approved the send when one was
 * recorded, so history names both the release and that decision row. It is
 * evidence, not a join the store can invent: a manual grab is legitimate and a
 * decision whose action was not `grab` is refused at the grab route, so the
 * only honest value is the one on the record, null included. The attempt chain
 * is derived from the intents the manager wrote before each send: that is what
 * answers "why did this retry on a different client".
 *
 * No route here mutates anything. Cancelling a grab would belong to the manager,
 * and the manager has no cancel entry point yet, so there is no cancel route: a
 * route that wrote a state the manager does not know how to reach would be a
 * second state machine.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  CONFIG,
  DOWNLOAD_STATE,
  DOWNLOAD_STATES,
  SqlGrabStore,
  catalogKeyOf,
  describeGrabEndReason,
  getDecision,
  isClosedSendState,
  isoTime,
  type DownloadState,
  type GrabHistoryPage,
  type GrabRecord,
  type GrabSendAttempt,
  type GrabStore,
  type MediaType,
  type SendIntent,
} from "@freebootarr/core";
import { HttpError, integerParam, listLimit, requireMethod, send } from "./http.js";

export interface DownloadsDeps {
  /** The store the manager writes to. The same instance, or the queue is empty. */
  readonly store: GrabStore;
  /** Injected so a test can pin an age; defaults to the wall clock. */
  readonly now?: () => number;
}

/**
 * The process-wide store. A manager must be given *this* instance for its grabs
 * to appear; a different store is a different queue.
 *
 * SQL-backed from the baseline schema: a grab that survives a restart is the whole
 * point of the queue, and a memory store loses every row on deploy. The memory
 * store stays exported for tests and for a caller that genuinely wants a
 * throwaway.
 */
const sharedStore: GrabStore = new SqlGrabStore();

/**
 * The one store, for whoever writes a grab. A second instance is a second
 * queue: the manager's grabs would never appear in these routes.
 */
export function grabStore(): GrabStore {
  return sharedStore;
}

export function defaultDownloadsDeps(): DownloadsDeps {
  return { store: sharedStore };
}

function compareCreatedAscending(left: GrabRecord, right: GrabRecord): number {
  if (left.createdAt !== right.createdAt) return left.createdAt - right.createdAt;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

function compareCreatedDescending(left: GrabRecord, right: GrabRecord): number {
  return -compareCreatedAscending(left, right);
}

interface AttemptView {
  readonly intentId: string;
  readonly clientId: string;
  readonly state: SendIntent["state"];
  readonly expectedId: string | null;
  readonly createdAt: string;
  readonly resolvedAt: string | null;
  /** How long the intent was unproven; null while it still is. */
  readonly waitedMs: number | null;
  /** True for the intent the grab currently points at. */
  readonly current: boolean;
}

function attemptView(intent: GrabSendAttempt, grab: GrabRecord): AttemptView {
  return {
    intentId: intent.id,
    clientId: intent.clientId,
    state: intent.state,
    expectedId: intent.expectedId,
    createdAt: isoTime(intent.createdAt),
    resolvedAt: intent.resolvedAt === null ? null : isoTime(intent.resolvedAt),
    waitedMs:
      intent.resolvedAt === null
        ? null
        : Math.max(0, intent.resolvedAt - intent.createdAt),
    current: intent.id === grab.intentId,
  };
}

/** Finished and cleaned grabs are history; the reported queue keeps failures. */
const REPORTED_QUEUE_EXCLUDED: ReadonlySet<DownloadState> = new Set([
  DOWNLOAD_STATE.finished,
  DOWNLOAD_STATE.cleaned,
]);

/** Older injected stores don't have the indexed read port. */
function fallbackChain(
  grab: GrabRecord,
  allGrabs: readonly GrabRecord[],
  intents: readonly SendIntent[],
): GrabSendAttempt[] {
  const sameRelease = allGrabs.filter((record) => record.releaseId === grab.releaseId);
  const until = sameRelease.reduce(
    (next, record) => compareCreatedAscending(record, grab) > 0
      ? Math.min(next, record.createdAt)
      : next,
    Number.POSITIVE_INFINITY,
  );
  const pointers = new Set(sameRelease.map((record) => record.intentId));
  return intents.filter((intent) => {
    if (intent.grabId !== undefined) return intent.grabId === grab.id;
    if (intent.releaseId !== grab.releaseId) return false;
    if (intent.id === grab.intentId) return true;
    return !pointers.has(intent.id) && intent.createdAt >= grab.createdAt && intent.createdAt < until;
  }).sort((left, right) => left.createdAt - right.createdAt);
}

async function readChains(
  store: GrabStore,
  grabs: readonly GrabRecord[],
  allGrabs?: readonly GrabRecord[],
): Promise<Map<string, AttemptView[]>> {
  if (grabs.length === 0) return new Map();
  const readChain = store.listSendChain?.bind(store);
  if (readChain !== undefined) {
    return new Map(await Promise.all(grabs.map(async (grab) =>
      [grab.id, (await readChain(grab)).map((intent) => attemptView(intent, grab))] as const)));
  }
  const [all, intents] = await Promise.all([allGrabs ?? store.listGrabs(), store.listIntents()]);
  return new Map(grabs.map((grab) =>
    [grab.id, fallbackChain(grab, all, intents).map((intent) => attemptView(intent, grab))] as const));
}

/**
 * The library subject behind a grab's approving decision. A manual grab has no
 * decision and therefore no link; a missing decision row keeps the honest null.
 */
function libraryTargetOf(grab: GrabRecord): { catalogKey: string; mediaType: MediaType } | null {
  if (grab.decisionId === null) return null;
  const decision = getDecision(grab.decisionId);
  if (decision === null) return null;
  return {
    catalogKey: catalogKeyOf(decision.mediaType, decision.subjectKind, decision.subjectId),
    mediaType: decision.mediaType,
  };
}

function grabView(grab: GrabRecord, now: number): Record<string, unknown> {
  const endReason = describeGrabEndReason(grab.endReason);
  const libraryTarget = libraryTargetOf(grab);
  return {
    id: grab.id,
    releaseId: grab.releaseId,
    title: grab.title ?? null,
    state: grab.state,
    attempts: grab.attempts,
    clientId: grab.clientId.length === 0 ? null : grab.clientId,
    clientItemId: grab.clientItemId,
    createdAt: isoTime(grab.createdAt),
    lastSeenAt: isoTime(grab.lastSeenAt),
    ageMs: Math.max(0, now - grab.createdAt),
    unseenForMs: Math.max(0, now - grab.lastSeenAt),
    endReason: grab.endReason,
    endReasonLabel: endReason?.label ?? null,
    endReasonHint: endReason?.hint ?? null,
    decisionId: grab.decisionId,
    catalogKey: libraryTarget?.catalogKey ?? null,
    mediaType: libraryTarget?.mediaType ?? null,
  };
}

function countRows(grabs: readonly GrabRecord[]): GrabHistoryPage["counts"] {
  const counts: Partial<Record<DownloadState, number>> = {};
  for (const grab of grabs) counts[grab.state] = (counts[grab.state] ?? 0) + 1;
  return counts;
}

function countsView(counts: GrabHistoryPage["counts"]): {
  total: number;
  byState: Record<string, number>;
} {
  const byState: Record<string, number> = {};
  let total = 0;
  for (const state of DOWNLOAD_STATES) {
    const count = counts[state] ?? 0;
    byState[state] = count;
    total += count;
  }
  return { total, byState };
}

async function readHistory(store: GrabStore, limit?: number): Promise<{
  page: GrabHistoryPage;
  allGrabs?: readonly GrabRecord[];
}> {
  if (store.listHistory !== undefined) return { page: await store.listHistory(limit) };
  const allGrabs = await store.listGrabs();
  const history = allGrabs.filter((grab) => isClosedSendState(grab.state)).sort(compareCreatedDescending);
  return {
    allGrabs,
    page: { grabs: history.slice(0, limit), counts: countRows(history) },
  };
}

/**
 * The queue every route means: a grab whose send has not closed.
 *
 * The v3 compat queue used to fall back to *every* grab when a store lacked
 * `listQueue`, so the same URL answered with different sets depending on the
 * store. One helper keeps the two routes on one definition.
 */
export async function openQueue(store: GrabStore): Promise<readonly GrabRecord[]> {
  return store.listQueue === undefined
    ? (await store.listGrabs())
        .filter((grab) => !isClosedSendState(grab.state))
        .sort(compareCreatedAscending)
    : await store.listQueue();
}

/**
 * The v3 queue's set: active, failed and vanished grabs.
 *
 * Finished and cleaned rows are history; a failed row is an explanation the
 * client still needs. `listQueue` is the app's own open-send view and excludes
 * the failure, so the two routes cannot share it.
 */
export async function reportedQueue(store: GrabStore): Promise<readonly GrabRecord[]> {
  if (store.listReported !== undefined) return store.listReported();
  // A store that knows its queue but not the reported set gets the queue: the
  // read stays bounded, and the failed rows it cannot report are older than
  // the interface it implements.
  if (store.listQueue !== undefined) return store.listQueue();
  return (await store.listGrabs())
    .filter((grab) => !REPORTED_QUEUE_EXCLUDED.has(grab.state))
    .sort(compareCreatedAscending);
}

/**
 * The attempt chain is the history's explanation, so it is included once per
 * grab. A queue row carries the attempt count instead: the chain belongs to the
 * detail view, and a queue of a hundred grabs should not ship a hundred chains
 * nobody has asked for.
 */
export async function handleDownloads(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  _method: string,
  deps: DownloadsDeps,
): Promise<boolean> {
  if (path !== "/api/downloads/queue" && path !== "/api/downloads/history") {
    if (!/^\/api\/downloads\/[^/]+$/.test(path)) return false;
  }
  if (!requireMethod(request, response, ["GET"])) return true;

  const now = deps.now === undefined ? Date.now() : deps.now();
  const { store } = deps;

  if (path === "/api/downloads/queue") {
    const queue = await openQueue(store);
    send(response, 200, {
      grabs: queue.map((grab) => grabView(grab, now)),
      counts: countsView(countRows(queue)),
      generatedAt: isoTime(now),
    });
    return true;
  }

  if (path === "/api/downloads/history") {
    // History is the one list that grows; a dashboard asks for the newest page
    // and the counts say how much is behind it. The queue is naturally small.
    // An absent `limit` is the shared page default, not "all of it": every
    // closed grab in the history, each with a three-way `UNION ALL` for its
    // chain, is exactly the unbounded read this page exists to avoid.
    const requested = integerParam(url, "limit");
    if (requested !== undefined && requested < 1) {
      throw new HttpError(400, "limit must be a positive integer");
    }
    const limit = requested === undefined ? listLimit(url) : Math.min(requested, CONFIG.list.maxLimit.default);

    const { page, allGrabs } = await readHistory(store, limit);
    const chains = await readChains(store, page.grabs, allGrabs);
    send(response, 200, {
      grabs: page.grabs.map((grab) => ({
        ...grabView(grab, now),
        outcome: grab.endReason ?? grab.state,
        chain: chains.get(grab.id) ?? [],
      })),
      counts: countsView(page.counts),
      returned: page.grabs.length,
      generatedAt: isoTime(now),
      note:
        "decisionId is the decision that approved the send when the caller recorded one; " +
        "it is null for a manual grab or a caller with no recorded decision",
    });
    return true;
  }

  const id = path.slice("/api/downloads/".length);
  const grab = await store.getGrab(id);
  if (grab === null) throw new HttpError(404, "grab not found");
  const chain = (await readChains(store, [grab])).get(grab.id) ?? [];

  send(response, 200, {
    grab: grabView(grab, now),
    chain,
    attemptsRecorded: chain.length,
    generatedAt: isoTime(now),
  });
  return true;
}
