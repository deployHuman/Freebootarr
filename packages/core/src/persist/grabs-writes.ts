/**
 * Write-side helpers for the grab store.
 *
 * Each helper runs inside the caller's transaction: the upsert of a grab or
 * intent, the attempt row and lifecycle event a transition earns, and the
 * admission checks that refuse a second active send. `grabs.ts` owns the
 * transaction boundary and the public store API.
 */

import type { DatabaseSync } from "../db.js";
import {
  CLOSED_SEND_STATES,
  DOWNLOAD_STATE,
  SEND_INTENT_STATE,
  type GrabRecord,
  type SendAdmission,
  type SendIntent,
} from "../downloads/types.js";
import { EVENT_TYPE } from "../events/types.js";
import { appendEvent } from "../events/stream.js";
import { loggerFor } from "../logs/root.js";
import { defaultSecretStore } from "../secrets/store.js";
import { messageOf } from "../errors.js";
import { PersistTransitionError } from "./errors.js";
import {
  CLOSED_STATE_PARAMS,
  GRAB_COLUMNS,
  INTENT_COLUMNS,
  UPSERT_GRAB,
  UPSERT_INTENT,
  grabFromRow,
  readGrabRow,
  splitReason,
  transitionOf,
  type GrabRow,
  type IntentRow,
} from "./grabs-rows.js";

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

export function writeGrab(database: DatabaseSync, record: GrabRecord, at: number): void {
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

export function writeIntent(database: DatabaseSync, record: SendIntent): void {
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

export function ownersOf(database: DatabaseSync, intent: IntentRow): GrabRow[] {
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

export function checkAdmission(
  database: DatabaseSync,
  grab: GrabRecord,
  exceptIntentId?: string,
): SendAdmission {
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

export function assertSendPair(grab: GrabRecord, intent: SendIntent): void {
  if (grab.intentId !== intent.id || grab.releaseId !== intent.releaseId ||
    grab.clientId !== intent.clientId || (intent.grabId !== undefined && intent.grabId !== grab.id)) {
    throw new PersistTransitionError("grab", grab.id, "the grab and intent do not identify the same send");
  }
}
