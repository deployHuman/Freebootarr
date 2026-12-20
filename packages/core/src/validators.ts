/**
 * The scalar validators the store and port types share.
 *
 * Each error type and wording is part of the public contract, so the copies had
 * to agree before moving here: identifiers, positive integers, bounded numbers
 * and the plain string check.
 */

/** A non-empty string, or a `TypeError` naming the field. */
export function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${field} must be a non-empty string`);
  }
  return value;
}

/** A non-empty string, returned trimmed, or a `TypeError` naming the field. */
export function requireTrimmedText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${field} must be a non-empty string`);
  }
  return value.trim();
}

/**
 * An optional string (`undefined`/`null` → `null`), or a `TypeError` naming the
 * field. A caller whose document spells absence as `null` may override the
 * refusal wording.
 */
export function optionalText(
  value: unknown,
  field: string,
  message: string = `${field} must be a string`,
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new TypeError(message);
  return value;
}

const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** An identifier matching the shared pattern, or a `TypeError` naming the field. */
export function requireIdentifier(value: unknown, field: string): string {
  if (typeof value !== "string" || !IDENTIFIER_PATTERN.test(value)) {
    throw new TypeError(`${field} must match ${IDENTIFIER_PATTERN} (got ${String(value)})`);
  }
  return value;
}

/** True when the value is a whole number of at least one. */
export function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

/** A whole number of at least one, or a `TypeError` naming the field. */
export function requirePositiveInteger(value: unknown, field: string): number {
  if (!isPositiveInteger(value)) {
    throw new TypeError(`${field} must be a positive integer`);
  }
  return value;
}

/** A positive integer within the safe-integer range, or a `TypeError` naming the field. */
export function requirePositiveSafeInteger(value: unknown, field: string): number {
  if (!isPositiveInteger(value) || !Number.isSafeInteger(value)) {
    throw new TypeError(`${field} must be a positive integer`);
  }
  return value;
}

/** A finite number above zero, or a `RangeError` naming the field. */
export function requirePositiveFiniteNumber(value: number, field: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${field} must be a positive finite number`);
  }
  return value;
}

/** A whole number of zero or more, or a `RangeError` naming the field. */
export function requireNonNegativeInteger(value: number, field: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${field} must be a non-negative integer`);
  }
  return value;
}

/** A string of any length, or a `TypeError` naming the field. */
export function requireStringValue(value: unknown, field: string): string {
  if (typeof value !== "string") throw new TypeError(`${field} must be a string`);
  return value;
}
