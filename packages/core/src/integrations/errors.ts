/**
 * The integration error taxonomy.
 *
 * Deliberately the same closed set of kinds callers already switch on for the
 * download port (`clients/types.ts`): a route or a job should be able to say
 * "auth, retry later, or bad configuration" once, no matter which external
 * system failed. `invalid` replaces the download port's client-specific
 * refusals because a media server has no categories to reject; `not-found` is
 * present because an item lookup against an instance that answers can be
 * absent without the instance being broken.
 *
 * `retryAfterMs` is evidence from the server, not a policy. Backoff lives
 * above the adapter; this field only carries what the response said.
 */

export const INTEGRATION_ERROR_KINDS = [
  "auth",
  "unavailable",
  "rate-limited",
  "invalid",
  "not-found",
] as const;
export type IntegrationErrorKind = (typeof INTEGRATION_ERROR_KINDS)[number];

export interface IntegrationErrorOptions {
  cause?: unknown;
  retryAfterMs?: number;
}

export class IntegrationError extends Error {
  readonly kind: IntegrationErrorKind;
  readonly retryAfterMs: number | null;

  constructor(kind: IntegrationErrorKind, message: string, options: IntegrationErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "IntegrationError";
    this.kind = kind;
    this.retryAfterMs = options.retryAfterMs ?? null;
  }

  static is(error: unknown): error is IntegrationError {
    return error instanceof IntegrationError;
  }
}

/**
 * Seconds or an HTTP date; absent or unparseable stays `null` rather than
 * becoming zero, because "retry now" is a different instruction.
 */
export function retryAfterMsFrom(header: string | null, now: number = Date.now()): number | null {
  const raw = header?.trim();
  if (raw === undefined || raw.length === 0) return null;
  if (/^\d+$/.test(raw)) return Number(raw) * 1000;
  const at = Date.parse(raw);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}
