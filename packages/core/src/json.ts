/**
 * The one home for "is this JSON value an object".
 *
 * A one-line type guard, and it had been copy-pasted into every module that
 * parsed untrusted JSON. The copies were identical, but a guard that decides
 * whether untrusted input is navigable is the wrong thing to have dozens of: the
 * day one of them starts accepting arrays, the modules that kept the strict
 * version are the ones that are safe, and nobody knows which is which.
 *
 * Every parser imports from here. `asRecord` is the same test for call sites that
 * want a value back instead of a narrowing.
 */

/** A plain JSON object: not `null`, not an array. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The same test as `isRecord`, for call sites that want `null` instead of narrowing. */
export function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}
