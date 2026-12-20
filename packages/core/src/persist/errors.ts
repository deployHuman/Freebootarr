/**
 * Typed failures for the persisted stores.
 *
 * A read returns null for an absent row: absence is a value, not an error.
 * A mutation has no such freedom — `markPlaced` on an id nobody wrote cannot
 * quietly do nothing, because a caller that believes it recorded placement
 * would move on with a lie. These errors make that case explicit and let a
 * caller branch on `code` instead of parsing a message.
 */

import { messageOf } from "../errors.js";

export type PersistErrorCode = "not-found" | "invalid-transition" | "invalid-input" | "conflict";

/** Whether a SQLite failure says the named table does not exist yet. */
export function isMissingTable(error: unknown, table: string): boolean {
  return messageOf(error).toLowerCase().includes(`no such table: ${table.toLowerCase()}`);
}

export class PersistError extends Error {
  readonly code: PersistErrorCode;

  constructor(code: PersistErrorCode, message: string) {
    super(message);
    this.name = "PersistError";
    this.code = code;
  }
}

export class PersistNotFoundError extends PersistError {
  readonly store: string;
  readonly id: string;

  constructor(store: string, id: string) {
    super("not-found", `${store} row not found: ${id}`);
    this.name = "PersistNotFoundError";
    this.store = store;
    this.id = id;
  }
}

export class PersistTransitionError extends PersistError {
  readonly store: string;
  readonly id: string;

  constructor(store: string, id: string, detail: string) {
    super("invalid-transition", `${store} ${id}: ${detail}`);
    this.name = "PersistTransitionError";
    this.store = store;
    this.id = id;
  }
}

/**
 * A row that cannot be written because another row already owns its key.
 *
 * Distinct from `invalid-input`: the value is well formed, the store simply
 * already maps that key somewhere else. The caller's next move is different too
 * — re-identify the subject, or decide the existing binding by hand — so it is
 * worth a code of its own rather than a 400.
 */
export class PersistConflictError extends PersistError {
  readonly store: string;
  readonly detail: string;

  constructor(store: string, detail: string) {
    super("conflict", `${store}: ${detail}`);
    this.name = "PersistConflictError";
    this.store = store;
    this.detail = detail;
  }
}
