/**
 * Retry policy, backoff and abort-signal plumbing for the outbound HTTP client.
 *
 * One curve and one set of retryable answers live here so an adapter never
 * re-types a backoff or decides for itself that a 503 is final.
 */

import { CONFIG } from "../config/index.js";
import type { HttpError } from "./types.js";

/**
 * A server that asks for a longer pause than this is asking the caller to come
 * back later; holding a worker for an hour is not obeying it. Not operator
 * editable: it is a bound on patience, not a tuning knob.
 *
 * Exported because a `Retry-After` is obeyed in two places — the retry in this
 * file and a provider-wide throttle defer — and the ceiling must be one number.
 */
export const RETRY_AFTER_CEILING_MS = 5 * 60_000;

/** Seconds or an HTTP date; absent or unparseable is `null`, never zero-by-guess. */
export function parseRetryAfter(value: string | null, now: number): number | null {
  const raw = value?.trim();
  if (raw === undefined || raw.length === 0) return null;
  if (/^\d+$/.test(raw)) return Number(raw) * 1000;
  const when = Date.parse(raw);
  return Number.isNaN(when) ? null : Math.max(0, when - now);
}

export interface CombinedSignal {
  readonly signal: AbortSignal;
  /** Removes the fallback listeners; a no-op when `AbortSignal.any` built the signal. */
  dispose(): void;
}

/**
 * `AbortSignal.any` where it exists; the two-listener form otherwise.
 *
 * A caller may hold its signal for the life of the process, so the fallback
 * returns a disposer: two listeners per exchange that are never removed are a
 * `MaxListenersExceededWarning` and a retained closure per request.
 */
export function combineSignals(
  timeout: AbortSignal,
  caller: AbortSignal | undefined,
): CombinedSignal {
  if (caller === undefined) return { signal: timeout, dispose: () => undefined };
  if (typeof AbortSignal.any === "function") {
    return { signal: AbortSignal.any([timeout, caller]), dispose: () => undefined };
  }

  const controller = new AbortController();
  const forward = (signal: AbortSignal): void => controller.abort(signal.reason);
  const listening: { signal: AbortSignal; listener: () => void }[] = [];
  for (const signal of [timeout, caller]) {
    if (signal.aborted) {
      forward(signal);
      continue;
    }
    const listener = (): void => forward(signal);
    signal.addEventListener("abort", listener, { once: true });
    listening.push({ signal, listener });
  }
  return {
    signal: controller.signal,
    dispose() {
      for (const { signal, listener } of listening) signal.removeEventListener("abort", listener);
      listening.length = 0;
    },
  };
}

/**
 * Exponential backoff with jitter.
 *
 * `attempt` is the number of the retry about to be made, starting at one, so
 * the first retry waits one `baseMs` step. The jitter is multiplicative and
 * applied before the cap, which keeps the curve J-shaped (each step roughly
 * doubles until it flattens) while never exceeding `maxMs`.
 */
export function backoffDelay(
  attempt: number,
  options: {
    baseMs?: number;
    maxMs?: number;
    jitterRatio?: number;
    random?: () => number;
  } = {},
): number {
  const baseMs = options.baseMs ?? CONFIG.http.backoffBaseMs.default;
  const maxMs = options.maxMs ?? CONFIG.http.backoffMaxMs.default;
  const jitterRatio = options.jitterRatio ?? CONFIG.http.jitterRatio.default;
  const random = options.random ?? Math.random;

  if (!Number.isFinite(attempt) || attempt < 0) {
    throw new RangeError("attempt must be a non-negative finite number");
  }
  if (!Number.isFinite(baseMs) || baseMs < 0) {
    throw new RangeError("baseMs must be a non-negative finite number");
  }
  if (!Number.isFinite(maxMs) || maxMs <= 0) {
    throw new RangeError("maxMs must be a positive finite number");
  }
  if (!Number.isFinite(jitterRatio) || jitterRatio < 0 || jitterRatio > 1) {
    throw new RangeError("jitterRatio must be between 0 and 1");
  }

  const exponent = Math.min(Math.max(0, Math.floor(attempt) - 1), 30);
  const raw = baseMs * 2 ** exponent;
  const jittered = raw * (1 - jitterRatio + 2 * jitterRatio * random());
  return Math.round(Math.min(maxMs, Math.max(0, jittered)));
}

/**
 * Which failures are worth another attempt. A 500 is a real answer and stays
 * final; 502/503/504 are a hop failing to answer.
 */
export function isRetryable(error: HttpError): boolean {
  if (error.kind === "rate-limited") return true;
  if (error.status !== null) {
    return error.status === 502 || error.status === 503 || error.status === 504;
  }
  return error.kind === "unreachable";
}
