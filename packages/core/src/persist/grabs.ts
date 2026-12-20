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
 *
 * Row shapes and SQL live in `grabs-rows.ts`, input validation in
 * `grabs-validation.ts` and the write/admission helpers in `grabs-writes.ts`.
 */

import { db, tx, type DatabaseSync } from "../db.js";
import {
  CLOSED_SEND_STATES,
  DOWNLOAD_STATE,
  SEND_INTENT_STATE,
  enforceGrabQuota,
  type DownloadState,
  type GrabAdmissionQuota,
  type GrabHistoryPage,
  type GrabRecord,
  type GrabSendAttempt,
  type GrabStore,
  type SendAdmission,
  type SendIntent,
} from "../downloads/types.js";
import { PersistTransitionError } from "./errors.js";
import { timestampField } from "./fields.js";
import {
  ACTIVE_STATE_FILTER,
  CLOSED_STATE_PARAMS,
  GRAB_COLUMNS,
  INTENT_COLUMNS,
  SEND_ATTEMPT_COLUMNS,
  attemptFromRow,
  grabFromRow,
  intentFromRow,
  readGrabRow,
  readIntentRow,
  sendAttemptFromRow,
  type AttemptRow,
  type GrabAttempt,
  type GrabRow,
  type IntentRow,
  type SendAttemptRow,
} from "./grabs-rows.js";
import { assertGrab, assertIntent } from "./grabs-validation.js";
import {
  assertSendPair,
  checkAdmission,
  ownersOf,
  writeGrab,
  writeIntent,
} from "./grabs-writes.js";

export type { GrabAttempt };

export interface SqlGrabStoreOptions {
  /**
   * Store clock for `updated_at` and attempt times. Injectable so a test can
   * compare two writes without waiting on real time.
   */
  readonly now?: () => number;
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

export function selectIntentEnvelopes(): { id: string; link: string }[] {
  return db().prepare("SELECT id, link FROM send_intents").all() as { id: string; link: string }[];
}

export function rewrapIntents(rewrap: (id: string, link: string) => string): void {
  tx((database) => {
    const update = database.prepare("UPDATE send_intents SET link = ? WHERE id = ?");
    for (const row of selectIntentEnvelopes()) update.run(rewrap(row.id, row.link), row.id);
  });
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
