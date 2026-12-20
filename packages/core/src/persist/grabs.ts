/**
 * The SQLite implementation of `GrabStore`.
 *
 * Single-writer only. SQLite modifies the database file in place, so a second
 * process across another uid can corrupt it; this store uses the process-wide
 * connection from `db.ts` and never opens its own. A worker that needs a grab
 * asks the API, never this file.
 *
 * One transaction per mutation: a save is an upsert plus, when the record
 * actually changed, one `grab_attempts` row, and both commit or neither does.
 * The attempt is written on a state change *and* on a send-attempt change, so
 * a failover refusal that stays in `queued` is still visible; a save that only
 * refreshes `lastSeenAt` writes none, because a poll is not a transition.
 *
 * `MemoryGrabStore` remains the contract: records are copied in and out,
 * absence reads as `null`, and every field survives a round trip unchanged.
 * The store adds two rules the memory store does not need. `attempts` may not
 * decrease — it counts sends, and history does not shrink. A decision link may
 * not be cleared either: it is evidence of which decision approved the send,
 * and a caller that loses it is rebuilding the record wrongly, not recording a
 * new fact. Either way, a rejected save leaves the row and its log exactly as
 * they were.
 *
 * The snapshot stores no release metadata (title, protocol, quality): the
 * record does not carry any. A grab is the send record keyed by `release_id`,
 * and the release's facts belong to the decision that approved it.
 */

import { db, tx, type DatabaseSync } from "../db.js";
import {
  CLOSED_SEND_STATES,
  DOWNLOAD_STATE,
  SEND_INTENT_STATE,
  enforceGrabQuota,
  isDownloadState,
  isSendIntentState,
  type DownloadState,
  type GrabAdmissionQuota,
  type GrabHistoryPage,
  type GrabRecord,
  type GrabSendAttempt,
  type GrabStore,
  type SendAdmission,
  type SendIntent,
} from "../downloads/types.js";
import { EVENT_TYPE } from "../events/types.js";
import { appendEvent } from "../events/stream.js";
import { loggerFor } from "../logs/root.js";
import { defaultSecretStore } from "../secrets/store.js";
import { PersistTransitionError } from "./errors.js";
import { requireStringValue } from "../validators.js";
import { nonEmptyText, timestampField } from "./fields.js";
import { sqlPlaceholders } from "./chunks.js";
import { messageOf } from "../errors.js";

const GRAB_COLUMNS =
  "id, release_id, title, intent_id, client_id, client_item_id, state, attempts, " +
  "last_seen_at, created_at, end_reason, decision_id, updated_at";

const SEND_ATTEMPT_COLUMNS = "id, client_id, expected_id, state, created_at, resolved_at";
const INTENT_COLUMNS = SEND_ATTEMPT_COLUMNS + ", release_id, link, category, marker, grab_id";
const CLOSED_STATE_PARAMS = sqlPlaceholders(CLOSED_SEND_STATES.length);

/**
 * The terminal states, written out rather than imported.
 *
 * A store cannot read the machine's predicate: `listActive` is the poller's
 * query and has to keep working if the vocabulary module moves. The literal
 * set is pinned against `isTerminalDownloadState` by `persist-grabs.test.ts`,
 * so a state added to one side without the other fails there.
 */
const ACTIVE_STATE_FILTER =
  `state NOT IN ('${DOWNLOAD_STATE.failed}', '${DOWNLOAD_STATE.vanished}', ` +
  `'${DOWNLOAD_STATE.cleaned}')`;

const UPSERT_GRAB = `
  INSERT INTO grabs
    (id, release_id, title, intent_id, client_id, client_item_id, state, attempts,
     last_seen_at_ms, created_at_ms, end_reason, decision_id, updated_at_ms)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    release_id = excluded.release_id,
    title = COALESCE(excluded.title, grabs.title),
    intent_id = excluded.intent_id,
    client_id = excluded.client_id,
    client_item_id = excluded.client_item_id,
    state = excluded.state,
    attempts = excluded.attempts,
    last_seen_at_ms = excluded.last_seen_at_ms,
    created_at_ms = excluded.created_at_ms,
    end_reason = excluded.end_reason,
    decision_id = excluded.decision_id,
    updated_at_ms = excluded.updated_at_ms
`;

const UPSERT_INTENT = `
  INSERT INTO send_intents
    (id, client_id, release_id, link, category, marker, expected_id, state, created_at_ms, resolved_at_ms, grab_id)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    client_id = excluded.client_id,
    release_id = excluded.release_id,
    link = excluded.link,
    category = excluded.category,
    marker = excluded.marker,
    expected_id = excluded.expected_id,
    state = excluded.state,
    created_at_ms = excluded.created_at_ms,
    resolved_at_ms = excluded.resolved_at_ms,
    grab_id = COALESCE(send_intents.grab_id, excluded.grab_id)
`;

interface GrabRow {
  id: string;
  release_id: string;
  title: string | null;
  intent_id: string;
  client_id: string;
  client_item_id: string | null;
  state: string;
  attempts: number;
  last_seen_at: number;
  created_at: number;
  end_reason: string | null;
  decision_id: number | null;
  updated_at: number;
}

interface SendAttemptRow {
  id: string;
  client_id: string;
  expected_id: string | null;
  state: string;
  created_at: number;
  resolved_at: number | null;
}

interface IntentRow extends SendAttemptRow {
  grab_id: string | null;
  release_id: string;
  link: string;
  category: string | null;
  marker: string;
}

interface AttemptRow {
  id: number;
  grab_id: string;
  attempt_no: number;
  from_state: string | null;
  outcome: string;
  client_id: string;
  reason_code: string | null;
  reason: string | null;
  at: number;
}

export interface SqlGrabStoreOptions {
  /**
   * Store clock for `updated_at` and attempt times. Injectable so a test can
   * compare two writes without waiting on real time.
   */
  readonly now?: () => number;
}

export interface GrabAttempt {
  readonly id: number;
  readonly grabId: string;
  readonly attemptNo: number;
  readonly fromState: DownloadState | null;
  readonly outcome: DownloadState;
  readonly clientId: string;
  readonly reasonCode: string | null;
  readonly reason: string | null;
  readonly at: number;
}

function optionalText(value: unknown, field: string): string | null {
  if (value === null) return null;
  return nonEmptyText(value, field);
}

/**
 * A decision link is a positive row id or nothing. Zero, a fraction, a string
 * and `undefined` are all refused: `undefined` would quietly become "no
 * decision", and the record type has no such value.
 */
function decisionLink(value: unknown): number | null {
  if (value === null) return null;
  if (!Number.isSafeInteger(value) || (value as number) <= 0) {
    throw new TypeError("grab.decisionId must be a positive integer or null");
  }
  return value as number;
}

function assertGrab(grab: GrabRecord): GrabRecord {
  nonEmptyText(grab.id, "grab.id");
  nonEmptyText(grab.releaseId, "grab.releaseId");
  if (grab.title !== undefined && grab.title !== null && grab.title.trim().length === 0) {
    throw new TypeError("grab.title must be a non-empty string when present");
  }
  requireStringValue(grab.intentId, "grab.intentId");
  requireStringValue(grab.clientId, "grab.clientId");
  optionalText(grab.clientItemId, "grab.clientItemId");
  if (!isDownloadState(grab.state)) {
    throw new TypeError(`grab.state must be a download state (got ${String(grab.state)})`);
  }
  timestampField(grab.attempts, "grab.attempts");
  timestampField(grab.lastSeenAt, "grab.lastSeenAt");
  timestampField(grab.createdAt, "grab.createdAt");
  optionalText(grab.endReason, "grab.endReason");
  decisionLink(grab.decisionId);
  return grab;
}

function assertIntent(intent: SendIntent): SendIntent {
  nonEmptyText(intent.id, "intent.id");
  if (intent.grabId !== undefined) nonEmptyText(intent.grabId, "intent.grabId");
  nonEmptyText(intent.clientId, "intent.clientId");
  nonEmptyText(intent.releaseId, "intent.releaseId");
  nonEmptyText(intent.link, "intent.link");
  if (intent.category !== null && typeof intent.category !== "string") {
    throw new TypeError("intent.category must be a string or null");
  }
  nonEmptyText(intent.marker, "intent.marker");
  optionalText(intent.expectedId, "intent.expectedId");
  if (!isSendIntentState(intent.state)) {
    throw new TypeError(`intent.state must be a send-intent state (got ${String(intent.state)})`);
  }
  timestampField(intent.createdAt, "intent.createdAt");
  if (intent.resolvedAt !== null) timestampField(intent.resolvedAt, "intent.resolvedAt");
  if ((intent.state === SEND_INTENT_STATE.pending) !== (intent.resolvedAt === null)) {
    throw new TypeError("a pending intent has no resolvedAt and a settled one has a time");
  }
  return intent;
}

function grabFromRow(row: GrabRow): GrabRecord {
  if (!isDownloadState(row.state)) {
    throw new Error(`grabs row ${row.id} has an unknown state: ${row.state}`);
  }
  return {
    id: row.id,
    releaseId: row.release_id,
    title: row.title ?? null,
    intentId: row.intent_id,
    clientId: row.client_id,
    clientItemId: row.client_item_id,
    state: row.state,
    attempts: Number(row.attempts),
    lastSeenAt: Number(row.last_seen_at),
    createdAt: Number(row.created_at),
    endReason: row.end_reason,
    decisionId: row.decision_id === null ? null : Number(row.decision_id),
  };
}

function sendAttemptFromRow(row: SendAttemptRow): GrabSendAttempt {
  if (!isSendIntentState(row.state)) {
    throw new Error(`send_intents row ${row.id} has an unknown state: ${row.state}`);
  }
  return {
    id: row.id,
    clientId: row.client_id,
    expectedId: row.expected_id,
    state: row.state,
    createdAt: Number(row.created_at),
    resolvedAt: row.resolved_at === null ? null : Number(row.resolved_at),
  };
}

function intentFromRow(row: IntentRow): SendIntent {
  return {
    ...sendAttemptFromRow(row),
    ...(row.grab_id === null ? {} : { grabId: row.grab_id }),
    releaseId: row.release_id,
    link: defaultSecretStore().open("intent", row.id, row.link),
    category: row.category,
    marker: row.marker,
  };
}

function attemptFromRow(row: AttemptRow): GrabAttempt {
  if (!isDownloadState(row.outcome)) {
    throw new Error(`grab_attempts row ${row.id} has an unknown outcome: ${row.outcome}`);
  }
  if (row.from_state !== null && !isDownloadState(row.from_state)) {
    throw new Error(`grab_attempts row ${row.id} has an unknown from_state: ${row.from_state}`);
  }
  return {
    id: Number(row.id),
    grabId: row.grab_id,
    attemptNo: Number(row.attempt_no),
    fromState: row.from_state,
    outcome: row.outcome,
    clientId: row.client_id,
    reasonCode: row.reason_code,
    reason: row.reason,
    at: Number(row.at),
  };
}

function readGrabRow(database: DatabaseSync, id: string): GrabRow | null {
  const row = database.prepare(`SELECT ${GRAB_COLUMNS} FROM grabs WHERE id = ?`).get(id) as
    | GrabRow
    | undefined;
  return row === undefined ? null : row;
}

function readIntentRow(database: DatabaseSync, id: string): IntentRow | null {
  const row = database
    .prepare(`SELECT ${INTENT_COLUMNS} FROM send_intents WHERE id = ?`)
    .get(id) as IntentRow | undefined;
  return row === undefined ? null : row;
}

/**
 * `send-refused:auth` becomes code `send-refused` and reason `auth`; a single
 * token keeps its whole self as the code. The vocabulary belongs to the
 * machine and the manager, so this splits the shape and never validates it.
 */
function splitReason(endReason: string | null): { code: string | null; reason: string | null } {
  if (endReason === null) return { code: null, reason: null };
  const match = /^([a-z][a-z0-9-]*)(?::(.+))?$/.exec(endReason);
  if (match === null) return { code: null, reason: endReason };
  return { code: match[1] ?? null, reason: match[2] ?? null };
}

/** The fields whose change is a transition. `lastSeenAt` is a read, not a state. */
function transitionOf(
  previous: GrabRow | null,
  next: GrabRecord,
): { changed: boolean; from: string | null } {
  if (previous === null) return { changed: true, from: null };
  const changed =
    previous.state !== next.state ||
    Number(previous.attempts) !== next.attempts ||
    previous.client_id !== next.clientId ||
    previous.client_item_id !== next.clientItemId ||
    previous.intent_id !== next.intentId ||
    previous.end_reason !== next.endReason ||
    previous.decision_id !== next.decisionId;
  return { changed, from: previous.state };
}

function appendAttempt(
  database: DatabaseSync,
  grab: GrabRecord,
  fromState: string | null,
  at: number,
): void {
  const next = database
    .prepare(
      "SELECT COALESCE(MAX(attempt_no), 0) + 1 AS next FROM grab_attempts WHERE grab_id = ?",
    )
    .get(grab.id) as unknown as { next: number };
  const { code, reason } = splitReason(grab.endReason);
  database
    .prepare(
      `INSERT INTO grab_attempts
         (grab_id, attempt_no, from_state, outcome, client_id, reason_code, reason, at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(grab.id, Number(next.next), fromState, grab.state, grab.clientId, code, reason, at);
}

/**
 * The lifecycle event a transition earns, if any.
 *
 * `grab.sent` and `grab.failed` are the two facts a notification subscriber
 * cannot infer from a page they did not open. The row stays the record; this is
 * the projection that puts the same fact on the event stream. It is written in
 * the same transaction as the row, so a crash cannot leave one without the
 * other. A project failure is logged and never rolls back a send that happened.
 */
function appendGrabEvent(record: GrabRecord, from: string | null, at: number): void {
  const sent = record.state === DOWNLOAD_STATE.sent && from !== DOWNLOAD_STATE.sent;
  const failed =
    (record.state === DOWNLOAD_STATE.failed || record.state === DOWNLOAD_STATE.vanished) &&
    from !== record.state;
  if (!sent && !failed) return;

  const { code, reason } = splitReason(record.endReason);
  try {
    appendEvent({
      type: sent ? EVENT_TYPE.grabSent : EVENT_TYPE.grabFailed,
      actor: "core:downloads",
      at: new Date(at).toISOString(),
      subjectKind: "grab",
      subjectId: record.id,
      payload: {
        grabId: record.id,
        releaseId: record.releaseId,
        decisionId: record.decisionId,
        clientId: record.clientId,
        clientItemId: record.clientItemId,
        attempts: record.attempts,
        state: record.state,
        code,
        reason,
      },
    });
  } catch (error) {
    loggerFor("downloads").warn("grab event was not recorded", {
      grabId: record.id,
      state: record.state,
      reason: messageOf(error),
    });
  }
}

/**
 * How many grabs were created at or after `sinceMs`.
 *
 * The rate limit's counting read. It lives here rather than in the route
 * because it is SQL over `grabs`, and it counts rows rather than successes:
 * a send that later fails still consumed an attempt, and a loop that fails
 * every time must still be stopped.
 */
export function selectGrabCountSince(sinceMs: number, database: DatabaseSync = db()): number {
  if (!Number.isSafeInteger(sinceMs) || sinceMs < 0) {
    throw new TypeError("sinceMs must be a non-negative safe integer");
  }
  const row = database
    .prepare("SELECT COUNT(*) AS count FROM grabs WHERE created_at_ms >= epoch_ms(?)")
    .get(sinceMs) as unknown as { count: number };
  return Number(row.count);
}

function writeGrab(database: DatabaseSync, record: GrabRecord, at: number): void {
  const previous = readGrabRow(database, record.id);
  if (previous !== null && record.attempts < Number(previous.attempts)) {
    throw new PersistTransitionError(
      "grab",
      record.id,
      `attempts cannot decrease (${Number(previous.attempts)} -> ${record.attempts})`,
    );
  }
  if (previous !== null && previous.decision_id !== null && record.decisionId === null) {
    throw new PersistTransitionError(
      "grab",
      record.id,
      `the decision link cannot be cleared (decision ${String(previous.decision_id)})`,
    );
  }
  database.prepare(UPSERT_GRAB).run(
    record.id,
    record.releaseId,
    record.title ?? null,
    record.intentId,
    record.clientId,
    record.clientItemId,
    record.state,
    record.attempts,
    record.lastSeenAt,
    record.createdAt,
    record.endReason,
    record.decisionId,
    at,
  );
  const transition = transitionOf(previous, record);
  if (transition.changed) {
    appendAttempt(database, record, transition.from, at);
    appendGrabEvent(record, transition.from, at);
  }
}

function writeIntent(database: DatabaseSync, record: SendIntent): void {
  database.prepare(UPSERT_INTENT).run(
    record.id,
    record.clientId,
    record.releaseId,
    defaultSecretStore().seal("intent", record.id, record.link),
    record.category,
    record.marker,
    record.expectedId,
    record.state,
    record.createdAt,
    record.resolvedAt,
    record.grabId ?? null,
  );
}

export function selectIntentEnvelopes(): { id: string; link: string }[] {
  return db().prepare("SELECT id, link FROM send_intents").all() as { id: string; link: string }[];
}

export function rewrapIntents(rewrap: (id: string, link: string) => string): void {
  tx((database) => {
    const update = database.prepare("UPDATE send_intents SET link = ? WHERE id = ?");
    for (const row of selectIntentEnvelopes()) update.run(rewrap(row.id, row.link), row.id);
  });
}

function ownersOf(database: DatabaseSync, intent: IntentRow): GrabRow[] {
  if (intent.grab_id !== null) {
    const owner = readGrabRow(database, intent.grab_id);
    return owner === null ? [] : [owner];
  }
  // Some pre-link intents still have the original grab's last-intent pointer.
  // This is evidence; timestamps and release ids alone are not.
  return database.prepare(
    `SELECT ${GRAB_COLUMNS} FROM grabs WHERE intent_id <> '' AND intent_id = ? LIMIT 2`,
  ).all(intent.id) as unknown as GrabRow[];
}

function checkAdmission(database: DatabaseSync, grab: GrabRecord, exceptIntentId?: string): SendAdmission {
  const pending = database.prepare(
    `SELECT ${INTENT_COLUMNS} FROM send_intents
       WHERE release_id = ? AND state = '${SEND_INTENT_STATE.pending}' AND id <> ?
       ORDER BY created_at_ms, rowid LIMIT 1`,
  ).get(grab.releaseId, exceptIntentId ?? "") as IntentRow | undefined;
  if (pending !== undefined) {
    const owners = ownersOf(database, pending);
    const only = owners.length === 1 ? owners[0] : undefined;
    return { accepted: false, existing: only === undefined ? null : grabFromRow(only) };
  }
  const active = database.prepare(
    `SELECT ${GRAB_COLUMNS} FROM grabs
       WHERE release_id = ? AND client_item_id IS NOT NULL AND state NOT IN (${CLOSED_STATE_PARAMS})
       ORDER BY created_at_ms DESC, rowid DESC LIMIT 1`,
  ).get(grab.releaseId, ...CLOSED_SEND_STATES) as GrabRow | undefined;
  return active === undefined
    ? { accepted: true }
    : { accepted: false, existing: grabFromRow(active) };
}

function assertSendPair(grab: GrabRecord, intent: SendIntent): void {
  if (grab.intentId !== intent.id || grab.releaseId !== intent.releaseId ||
    grab.clientId !== intent.clientId || (intent.grabId !== undefined && intent.grabId !== grab.id)) {
    throw new PersistTransitionError("grab", grab.id, "the grab and intent do not identify the same send");
  }
}

export class SqlGrabStore implements GrabStore {
  private readonly clock: () => number;

  constructor(options: SqlGrabStoreOptions = {}) {
    this.clock = options.now ?? Date.now;
  }

  async saveGrab(grab: GrabRecord): Promise<void> {
    const record = assertGrab({ ...grab });
    const at = timestampField(this.clock(), "now");
    tx((database) => writeGrab(database, record, at));
  }

  async saveIntent(intent: SendIntent): Promise<void> {
    const record = assertIntent({ ...intent });
    tx((database) => writeIntent(database, record));
  }

  async beginSend(
    grab: GrabRecord,
    intent: SendIntent,
    refused?: SendIntent,
    quota?: GrabAdmissionQuota,
  ): Promise<SendAdmission> {
    const record = assertGrab(grab);
    const pending = assertIntent(intent);
    assertSendPair(record, pending);
    if (pending.state !== SEND_INTENT_STATE.pending) {
      throw new PersistTransitionError("intent", pending.id, "a new send must be pending");
    }
    const at = timestampField(this.clock(), "now");

    return tx((database) => {
      const admission = checkAdmission(database, record, refused?.id);
      if (!admission.accepted) return admission;
      if (refused !== undefined) {
        const previous = readIntentRow(database, refused.id);
        const owner = readGrabRow(database, record.id);
        if (previous?.state !== SEND_INTENT_STATE.pending || previous.grab_id !== record.id ||
          owner === null || owner.intent_id !== refused.id || owner.decision_id !== record.decisionId) {
          return { accepted: false, existing: owner === null ? null : grabFromRow(owner) };
        }
        const abandoned = assertIntent(refused);
        if (abandoned.state !== SEND_INTENT_STATE.abandoned || abandoned.id === pending.id) {
          throw new PersistTransitionError("intent", abandoned.id, "failover requires a distinct, refused send");
        }
        writeIntent(database, {
          ...intentFromRow(previous),
          state: SEND_INTENT_STATE.abandoned,
          resolvedAt: abandoned.resolvedAt,
        });
      } else {
        enforceGrabQuota(quota, record.createdAt, (since) => selectGrabCountSince(since, database));
      }
      if (readIntentRow(database, pending.id) !== null) {
        throw new PersistTransitionError("intent", pending.id, "a new send must have a new intent id");
      }
      writeGrab(database, record, at);
      writeIntent(database, { ...pending, grabId: record.id });
      return admission;
    });
  }

  async settleSend(grab: GrabRecord, intent: SendIntent): Promise<boolean> {
    const record = assertGrab(grab);
    const settled = assertIntent(intent);
    assertSendPair(record, settled);
    if (settled.state === SEND_INTENT_STATE.pending) {
      throw new PersistTransitionError("intent", settled.id, "settlement must resolve or abandon the intent");
    }
    const at = timestampField(this.clock(), "now");

    return tx((database) => {
      const previous = readIntentRow(database, settled.id);
      if (previous?.state !== SEND_INTENT_STATE.pending || previous.release_id !== record.releaseId ||
        previous.client_id !== record.clientId ||
        (previous.grab_id !== null && previous.grab_id !== record.id)) return false;
      const owners = ownersOf(database, previous);
      const owner = owners[0];
      if (owners.length > 1 || (owner !== undefined &&
        (owner.id !== record.id || owner.intent_id !== settled.id ||
          owner.decision_id !== record.decisionId))) return false;
      if (owner === undefined && readGrabRow(database, record.id) !== null) return false;
      writeGrab(database, record, at);
      writeIntent(database, {
        ...intentFromRow(previous),
        grabId: record.id,
        state: settled.state,
        expectedId: settled.expectedId,
        resolvedAt: settled.resolvedAt,
      });
      return true;
    });
  }

  async getGrab(id: string): Promise<GrabRecord | null> {
    if (typeof id !== "string" || id.length === 0) return null;
    const row = readGrabRow(db(), id);
    return row === null ? null : grabFromRow(row);
  }

  async getIntent(id: string): Promise<SendIntent | null> {
    if (typeof id !== "string" || id.length === 0) return null;
    const row = readIntentRow(db(), id);
    return row === null ? null : intentFromRow(row);
  }

  async listGrabs(): Promise<readonly GrabRecord[]> {
    const rows = db()
      .prepare(`SELECT ${GRAB_COLUMNS} FROM grabs ORDER BY rowid`)
      .all() as unknown as GrabRow[];
    return rows.map(grabFromRow);
  }

  async listIntents(): Promise<readonly SendIntent[]> {
    const rows = db()
      .prepare(`SELECT ${INTENT_COLUMNS} FROM send_intents ORDER BY rowid`)
      .all() as unknown as IntentRow[];
    return rows.map(intentFromRow);
  }

  async listPendingIntents(): Promise<readonly SendIntent[]> {
    const rows = db()
      .prepare(
        `SELECT ${INTENT_COLUMNS} FROM send_intents
          WHERE state = '${SEND_INTENT_STATE.pending}' ORDER BY rowid`,
      )
      .all() as unknown as IntentRow[];
    return rows.map(intentFromRow);
  }

  async countIntentsByClient(): Promise<ReadonlyMap<string, number>> {
    const rows = db()
      .prepare("SELECT client_id, COUNT(*) AS count FROM send_intents GROUP BY client_id")
      .all() as unknown as { client_id: string; count: number }[];
    return new Map(rows.map((row) => [row.client_id, Number(row.count)] as const));
  }

  async findByIntent(intentId: string): Promise<GrabRecord | null> {
    const row = db()
      .prepare(
        `SELECT ${GRAB_COLUMNS} FROM grabs WHERE intent_id = ?
          ORDER BY created_at_ms DESC, rowid DESC LIMIT 1`,
      )
      .get(intentId) as unknown as GrabRow | undefined;
    return row === undefined ? null : grabFromRow(row);
  }

  async latestIntentFor(releaseId: string, clientId: string): Promise<SendIntent | null> {
    const row = db()
      .prepare(
        `SELECT ${INTENT_COLUMNS} FROM send_intents
          WHERE release_id = ? AND client_id = ? AND expected_id IS NOT NULL
          ORDER BY created_at_ms DESC, rowid DESC LIMIT 1`,
      )
      .get(releaseId, clientId) as unknown as IntentRow | undefined;
    return row === undefined ? null : intentFromRow(row);
  }

  async listQueue(): Promise<readonly GrabRecord[]> {
    const rows = db().prepare(
      `SELECT ${GRAB_COLUMNS} FROM grabs WHERE state NOT IN (${CLOSED_STATE_PARAMS})
         ORDER BY created_at_ms, id`,
    ).all(...CLOSED_SEND_STATES) as unknown as GrabRow[];
    return rows.map(grabFromRow);
  }

  /**
   * What the poller may still act on: every grab that is not terminal.
   *
   * Deliberately not `listQueue`: a finished download is no longer queued, but
   * the poller still reconciles it until its bytes are imported, and the
   * import job's own reads need it. Terminal rows never return here, so the
   * thirty-second tick reads the active set rather than the whole history.
   */
  async listActive(): Promise<readonly GrabRecord[]> {
    const rows = db().prepare(
      `SELECT ${GRAB_COLUMNS} FROM grabs WHERE ${ACTIVE_STATE_FILTER} ORDER BY rowid`,
    ).all() as unknown as GrabRow[];
    return rows.map(grabFromRow);
  }

  async listReported(): Promise<readonly GrabRecord[]> {
    const rows = db().prepare(
      `SELECT ${GRAB_COLUMNS} FROM grabs
        WHERE state NOT IN ('${DOWNLOAD_STATE.finished}', '${DOWNLOAD_STATE.cleaned}')
        ORDER BY created_at_ms, id`,
    ).all() as unknown as GrabRow[];
    return rows.map(grabFromRow);
  }

  async listHistory(limit?: number): Promise<GrabHistoryPage> {
    const database = db();
    const countRows = database.prepare(
      `SELECT state, COUNT(*) AS count FROM grabs WHERE state IN (${CLOSED_STATE_PARAMS})
         GROUP BY state`,
    ).all(...CLOSED_SEND_STATES) as unknown as { state: DownloadState; count: number }[];
    const counts: Partial<Record<DownloadState, number>> = {};
    for (const row of countRows) counts[row.state] = Number(row.count);
    const order = "ORDER BY created_at_ms DESC, id DESC";
    const select = `SELECT ${GRAB_COLUMNS} FROM grabs`;
    if (limit === undefined) {
      const rows = database.prepare(
        `${select} WHERE state IN (${CLOSED_STATE_PARAMS}) ${order}`,
      ).all(...CLOSED_SEND_STATES) as unknown as GrabRow[];
      return { grabs: rows.map(grabFromRow), counts };
    }

    // The existing (state, created_at_ms) index can limit each state before the
    // final merge. No state needs more than the requested page to fill it.
    const perState = `SELECT * FROM (${select} WHERE state = ? ${order} LIMIT ?)`;
    const candidates = CLOSED_SEND_STATES.map(() => perState).join(" UNION ALL ");
    const pageSize = Math.min(limit, Number.MAX_SAFE_INTEGER);
    const rows = database.prepare(
      `SELECT * FROM (${candidates}) ORDER BY created_at DESC, id DESC LIMIT ?`,
    ).all(...CLOSED_SEND_STATES.flatMap((state) => [state, pageSize]), pageSize) as unknown as GrabRow[];
    return { grabs: rows.map(grabFromRow), counts };
  }

  async listSendChain(grab: GrabRecord): Promise<readonly GrabSendAttempt[]> {
    const database = db();
    // Include the next grab even when it isn't in the current page or state.
    const next = database.prepare(
      `SELECT created_at FROM grabs WHERE release_id = ? AND (created_at_ms, id) > (?, ?)
         ORDER BY created_at_ms, id LIMIT 1`,
    ).get(grab.releaseId, grab.createdAt, grab.id) as { created_at: number } | undefined;
    const until = next?.created_at ?? null;
    const select = `SELECT ${SEND_ATTEMPT_COLUMNS}, rowid AS send_order FROM send_intents AS intent`;
    // These branches are disjoint. A linked attempt never falls back to a
    // time range, and a legacy exact pointer wins over every such guess.
    const rows = database.prepare(`
      ${select} WHERE grab_id = ?
      UNION ALL
      ${select} WHERE grab_id IS NULL AND release_id = ? AND id = ?
      UNION ALL
      ${select} WHERE grab_id IS NULL AND release_id = ?
        AND created_at_ms >= epoch_ms(?) AND (? IS NULL OR created_at_ms < epoch_ms(?))
        AND NOT EXISTS (
          SELECT 1 FROM grabs AS owner
          WHERE owner.intent_id <> '' AND owner.intent_id = intent.id AND owner.release_id = intent.release_id
        )
      ORDER BY created_at, send_order
    `).all(
      grab.id, grab.releaseId, grab.intentId, grab.releaseId, grab.createdAt, until, until,
    ) as unknown as SendAttemptRow[];
    return rows.map(sendAttemptFromRow);
  }

  /** The transition log for one grab, oldest first. */
  async listAttempts(grabId: string): Promise<readonly GrabAttempt[]> {
    const rows = db()
      .prepare(
        `SELECT id, grab_id, attempt_no, from_state, outcome, client_id,
                reason_code, reason, at
         FROM grab_attempts WHERE grab_id = ? ORDER BY attempt_no`,
      )
      .all(grabId) as unknown as AttemptRow[];
    return rows.map(attemptFromRow);
  }
}
