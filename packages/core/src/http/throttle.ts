/**
 * A serial rate limiter with an injectable clock.
 *
 * Provider pacing is a measured fact, not a guess: MusicBrainz at 1.1 s spacing
 * drew 40% 503 responses, 1.2 s drew 12%, and 2.0 s drew none. Requests are
 * queued and never dropped, because a dropped lookup silently becomes a missing
 * entity in the database. `defer()` exists because a 429 or `Retry-After` is
 * about the whole client, not the one call that happened to fail.
 *
 * It sits beside the HTTP client rather than inside it: a byte cap, a timeout
 * and a redirect limit are properties of one exchange, while the interval
 * between two exchanges belongs to the provider, which is the only layer that
 * knows how many providers are talking to the same host.
 */

import { CONFIG } from "../config/index.js";
import { RETRY_AFTER_CEILING_MS } from "./client.js";

export interface ThrottleClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const SYSTEM_THROTTLE_CLOCK: ThrottleClock = {
  now: () => Date.now(),
  // A pause must never be the reason a shutting-down process stays alive; the
  // request waiting on it already holds its own socket open.
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()),
};

export interface SerialThrottleOptions {
  readonly intervalMs?: number;
  readonly clock?: ThrottleClock;
}

export class SerialThrottle {
  private readonly intervalMs: number;
  private readonly clock: ThrottleClock;
  private tail: Promise<unknown> = Promise.resolve();
  private nextStartAt = 0;

  constructor(options: SerialThrottleOptions = {}) {
    const intervalMs = options.intervalMs ?? CONFIG.provider.requestIntervalMs.default;
    if (!Number.isFinite(intervalMs) || intervalMs < 0) {
      throw new RangeError("throttle interval must be a non-negative finite number");
    }
    this.intervalMs = intervalMs;
    this.clock = options.clock ?? SYSTEM_THROTTLE_CLOCK;
  }

  get interval(): number {
    return this.intervalMs;
  }

  /**
   * Runs `task` after every earlier task, starting no sooner than the interval
   * after the previous start. Failures reject only the caller's promise; the
   * queue keeps moving, so one bad lookup cannot wedge the provider.
   */
  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(async () => {
      await this.waitForSlot();
      return task();
    });
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /**
   * Delays the whole queue, not just the call that saw the header.
   *
   * The pause is capped at the same ceiling the transport's retry uses. A
   * `Retry-After` is a number the provider chooses, and an unbounded one would
   * park every later lookup behind a timer measured in years — a queue that
   * never starts is worse than one that retries early and is told again.
   */
  defer(ms: number): void {
    if (!Number.isFinite(ms) || ms <= 0) return;
    const capped = Math.min(ms, RETRY_AFTER_CEILING_MS);
    this.nextStartAt = Math.max(this.nextStartAt, this.clock.now() + capped);
  }

  private async waitForSlot(): Promise<void> {
    // Re-check after sleeping: a Retry-After may arrive while this task waits.
    for (;;) {
      const wait = this.nextStartAt - this.clock.now();
      if (wait <= 0) break;
      await this.clock.sleep(wait);
    }
    this.nextStartAt = this.clock.now() + this.intervalMs;
  }
}

/**
 * Process-wide throttles, one per key.
 *
 * An adapter is rebuilt per request, so a throttle owned by the adapter dies
 * with it and two overlapping requests open two connections to one tracker.
 * The map lives here instead: the first caller creates the queue and every
 * later adapter for the same key joins it. The key is a provider id, not a host,
 * because one provider row is one configured tracker and a host may serve
 * several independent endpoints.
 */
const PROCESS_THROTTLES = new Map<string, SerialThrottle>();

export function processThrottle(
  key: string,
  options: SerialThrottleOptions = {},
): SerialThrottle {
  const existing = PROCESS_THROTTLES.get(key);
  if (existing !== undefined) return existing;

  const created = new SerialThrottle(options);
  PROCESS_THROTTLES.set(key, created);
  return created;
}

/** The pacer every search and resolve on one indexer passes through. */
export function indexerPacer(
  indexerId: string,
  options: SerialThrottleOptions = {},
): SerialThrottle {
  return processThrottle(`indexer:${indexerId}`, options);
}

/** Test isolation: a real process never clears a live queue. */
export function resetIndexerPacers(): void {
  resetProcessThrottles("indexer:");
}

/**
 * Drop every process-wide queue whose key starts with `prefix`.
 *
 * The prefix, not the whole map, because a test file that resets its own queues
 * must not silently reset another's — and a queue is process-wide by design, so
 * clearing it is the only way a fake clock can own one.
 */
export function resetProcessThrottles(prefix: string): void {
  for (const key of [...PROCESS_THROTTLES.keys()]) {
    if (key.startsWith(prefix)) PROCESS_THROTTLES.delete(key);
  }
}
