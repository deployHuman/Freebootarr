/**
 * Deep, non-mutating redaction for log context.
 *
 * This is the only guard between a log line and a credential, so it is also
 * written to be the guard that cannot throw: a throwing getter, a BigInt, a
 * function or a cycle in a caller's object must degrade into a placeholder
 * rather than escape as an exception from a log call. For the same reason the
 * output is JSON-safe — the sinks serialise it without a second chance to fail.
 */

export const REDACTED = "[redacted]";
export const TRUNCATED = "[truncated]";
export const CIRCULAR = "[circular]";
export const UNREADABLE = "[unreadable]";
export const UNSERIALISABLE = "[unserialisable]";

const SENSITIVE =
  /^(pass(word)?|secret|token|api[-_]?key|apikey|authorization|cookie|credential|session)$/i;

const DEFAULT_DEPTH = 6;
const DEFAULT_ARRAY = 100;

/**
 * Credentials that appear inside a *string*, not under a sensitive key.
 *
 * The key-name rule cannot see an error message that was built by concatenation
 * — `fetch https://host/api?apikey=… failed` is the ordinary shape of one — so
 * the two forms a credential takes in free text are scrubbed as well: a query
 * parameter and a bearer header. Both keep the name so the line still explains
 * what failed.
 *
 * A bare `?key=` is in the list on purpose. It is the one name that is often
 * not a credential, and redacting a harmless value in a diagnostic copy is the
 * failure this side of the trade — a leaked key in the database is the other,
 * and it does not have a second copy to fall back on.
 */
const QUERY_SECRET =
  /([?&](?:apikey|api[_-]?key|token|password|passwd|secret|auth|key)=)[^&\s"'#]+/gi;
const BEARER = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi;

/** Replace a credential inside a free-text string, leaving the rest intact. */
export function scrubText(value: string): string {
  return value.replace(QUERY_SECRET, `$1${REDACTED}`).replace(BEARER, `$1 ${REDACTED}`);
}

export interface RedactOptions {
  maxDepth?: number;
  maxArray?: number;
}

interface Limits {
  maxDepth: number;
  maxArray: number;
}

function positive(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value < 1) return fallback;
  return Math.trunc(value);
}

function walk(value: unknown, depth: number, limits: Limits, ancestors: Set<object>): unknown {
  if (value === null) return null;

  if (typeof value === "string") return scrubText(value);
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "bigint") return `${String(value)}n`;
  if (typeof value === "undefined") return null;
  if (typeof value === "function") return "[function]";
  if (typeof value === "symbol") return "[symbol]";

  if (depth > limits.maxDepth) return TRUNCATED;

  const object = value;
  if (object instanceof Date) {
    try {
      return object.toISOString();
    } catch {
      return UNREADABLE;
    }
  }
  if (object instanceof Error) {
    return { name: readText(object, "name", "Error"), message: readText(object, "message", "") };
  }

  if (ancestors.has(object)) return CIRCULAR;
  ancestors.add(object);
  try {
    if (Array.isArray(object)) return walkArray(object, depth, limits, ancestors);
    return walkObject(object, depth, limits, ancestors);
  } finally {
    ancestors.delete(object);
  }
}

function walkArray(
  array: readonly unknown[],
  depth: number,
  limits: Limits,
  ancestors: Set<object>,
): unknown[] {
  const out: unknown[] = [];
  let length = 0;
  try {
    length = array.length;
  } catch {
    return [UNREADABLE];
  }

  const capped = Math.min(Number.isFinite(length) ? Math.max(Math.trunc(length), 0) : 0, limits.maxArray);
  for (let index = 0; index < capped; index += 1) {
    try {
      out.push(walk(array[index], depth + 1, limits, ancestors));
    } catch {
      out.push(UNREADABLE);
    }
  }
  // The marker is appended rather than replacing entry 100 so the survivor
  // count stays exactly the cap and the truncation is still visible.
  if (length > capped) out.push(TRUNCATED);
  return out;
}

function walkObject(
  object: object,
  depth: number,
  limits: Limits,
  ancestors: Set<object>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  let keys: string[];
  try {
    keys = Object.keys(object);
  } catch {
    return { value: UNREADABLE };
  }

  for (const key of keys) {
    const define = (entry: unknown): void => {
      // `out[key] = ...` would run the `__proto__` setter for that one key.
      Object.defineProperty(out, key, {
        value: entry,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    };
    if (SENSITIVE.test(key)) {
      define(REDACTED);
      continue;
    }
    try {
      define(walk((object as Record<string, unknown>)[key], depth + 1, limits, ancestors));
    } catch {
      define(UNREADABLE);
    }
  }
  return out;
}

function readText(object: object, key: string, fallback: string): string {
  try {
    const value = (object as Record<string, unknown>)[key];
    return typeof value === "string" ? value : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Copy `value` with sensitive keys masked, cycles marked and depth/width
 * bounded. The input is never modified: callers keep owning their object.
 */
export function redact(value: unknown, options: RedactOptions = {}): unknown {
  const limits: Limits = {
    maxDepth: positive(options.maxDepth, DEFAULT_DEPTH),
    maxArray: positive(options.maxArray, DEFAULT_ARRAY),
  };
  try {
    return walk(value, 1, limits, new Set());
  } catch {
    return UNSERIALISABLE;
  }
}

/**
 * `JSON.stringify` that reports failure as `null` instead of throwing, because
 * every sink needs the text and none of them is allowed to fail the caller.
 */
export function safeStringify(value: unknown): string | null {
  try {
    const text = JSON.stringify(value);
    return typeof text === "string" ? text : null;
  } catch {
    return null;
  }
}
