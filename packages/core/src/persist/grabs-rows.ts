/**
 * Row shapes, SQL fragments and row mappers for the grab store.
 *
 * Pure mapping: these helpers turn a SQLite row into the store's record type
 * and back without opening a transaction. `grabs.ts` owns the writes.
 */

import type { DatabaseSync } from "../db.js";
import {
  CLOSED_SEND_STATES,
  DOWNLOAD_STATE,
  isDownloadState,
  isSendIntentState,
  type DownloadState,
  type GrabRecord,
  type GrabSendAttempt,
  type SendIntent,
} from "../downloads/types.js";
import { defaultSecretStore } from "../secrets/store.js";
import { sqlPlaceholders } from "./chunks.js";

export const GRAB_COLUMNS =
  "id, release_id, title, intent_id, client_id, client_item_id, state, attempts, " +
  "last_seen_at, created_at, end_reason, decision_id, updated_at";

export const SEND_ATTEMPT_COLUMNS = "id, client_id, expected_id, state, created_at, resolved_at";
export const INTENT_COLUMNS = SEND_ATTEMPT_COLUMNS + ", release_id, link, category, marker, grab_id";
export const CLOSED_STATE_PARAMS = sqlPlaceholders(CLOSED_SEND_STATES.length);

/**
 * The terminal states, written out rather than imported.
 *
 * A store cannot read the machine's predicate: `listActive` is the poller's
 * query and has to keep working if the vocabulary module moves. The literal
 * set is pinned against `isTerminalDownloadState` by `persist-grabs.test.ts`,
 * so a state added to one side without the other fails there.
 */
export const ACTIVE_STATE_FILTER =
  `state NOT IN ('${DOWNLOAD_STATE.failed}', '${DOWNLOAD_STATE.vanished}', ` +
  `'${DOWNLOAD_STATE.cleaned}')`;

export const UPSERT_GRAB = `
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

export const UPSERT_INTENT = `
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

export interface GrabRow {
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

export interface SendAttemptRow {
  id: string;
  client_id: string;
  expected_id: string | null;
  state: string;
  created_at: number;
  resolved_at: number | null;
}

export interface IntentRow extends SendAttemptRow {
  grab_id: string | null;
  release_id: string;
  link: string;
  category: string | null;
  marker: string;
}

export interface AttemptRow {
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

export function grabFromRow(row: GrabRow): GrabRecord {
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

export function sendAttemptFromRow(row: SendAttemptRow): GrabSendAttempt {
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

export function intentFromRow(row: IntentRow): SendIntent {
  return {
    ...sendAttemptFromRow(row),
    ...(row.grab_id === null ? {} : { grabId: row.grab_id }),
    releaseId: row.release_id,
    link: defaultSecretStore().open("intent", row.id, row.link),
    category: row.category,
    marker: row.marker,
  };
}

export function attemptFromRow(row: AttemptRow): GrabAttempt {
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

export function readGrabRow(database: DatabaseSync, id: string): GrabRow | null {
  const row = database.prepare(`SELECT ${GRAB_COLUMNS} FROM grabs WHERE id = ?`).get(id) as
    | GrabRow
    | undefined;
  return row === undefined ? null : row;
}

export function readIntentRow(database: DatabaseSync, id: string): IntentRow | null {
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
export function splitReason(
  endReason: string | null,
): { code: string | null; reason: string | null } {
  if (endReason === null) return { code: null, reason: null };
  const match = /^([a-z][a-z0-9-]*)(?::(.+))?$/.exec(endReason);
  if (match === null) return { code: null, reason: endReason };
  return { code: match[1] ?? null, reason: match[2] ?? null };
}

/** The fields whose change is a transition. `lastSeenAt` is a read, not a state. */
export function transitionOf(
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
