/**
 * The one home for safe JSON parsing of stored and column values.
 *
 * A stored JSON column can be corrupt: a hand-edited database, a race or a
 * half-written row. `JSON.parse` throws a `SyntaxError` that names neither the
 * table nor the column, so every reader that called it directly could turn one
 * bad audit row into a failed listing. `tryParseJson` and `tryParseJsonObject`
 * wrap the parse in a result object, so each reader decides — skip, fall back,
 * or throw a message that names the row and column — at its own edge.
 *
 * The same module owns "is this JSON value an object". A guard that decides
 * whether untrusted input is navigable is the wrong thing to have dozens of:
 * the day one copy starts accepting arrays, the modules that kept the strict
 * version are the ones that are safe, and nobody knows which is which. Every
 * parser imports `isRecord` from here; `asRecord` is the same test for call
 * sites that want a value back instead of a narrowing. The UI has its own local
 * mirror in `packages/ui/lib/api.ts`; it must not import core.
 */

/** A plain JSON object: not `null`, not an array. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The same test as `isRecord`, for call sites that want `null` instead of narrowing. */
export function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

/** The outcome of a safe parse: a value, or a refusal that carries no error. */
export type JsonParseResult<T = unknown> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false };

/** `JSON.parse` without throwing: invalid JSON answers `{ ok: false }`. */
export function tryParseJson(text: string): JsonParseResult {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

/** `tryParseJson` narrowed to a plain object; arrays and `null` are refusals. */
export function tryParseJsonObject(text: string): JsonParseResult<Record<string, unknown>> {
  const parsed = tryParseJson(text);
  if (!parsed.ok || !isRecord(parsed.value)) return { ok: false };
  return { ok: true, value: parsed.value };
}
