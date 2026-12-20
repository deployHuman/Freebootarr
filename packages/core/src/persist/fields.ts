/**
 * Validation helpers shared by the persistence stores.
 *
 * `nonEmptyText` refuses an empty string without trimming, because stored
 * identifiers are compared literally. `timestampField` accepts a non-negative
 * safe integer epoch and `requireDatabase` picks the passed connection or the
 * process singleton.
 */

import { db, type DatabaseSync } from "../db.js";

export function nonEmptyText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${field} must be a non-empty string`);
  }
  return value;
}

export function timestampField(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new TypeError(`${field} must be a non-negative safe integer`);
  }
  return value as number;
}

export function requireDatabase(database?: DatabaseSync): DatabaseSync {
  return database ?? db();
}
