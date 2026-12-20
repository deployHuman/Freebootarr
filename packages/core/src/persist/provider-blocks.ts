/**
 * A provider's block survives the process, so a crash loop cannot worsen it.
 *
 * The in-memory `SerialThrottle.defer()` is the right mechanism for pacing one
 * queue and the wrong one for a ban: it forgets on restart, and a process that
 * restarts every thirty seconds re-asks immediately. MusicBrainz measures the
 * rate for the whole source address, so the answer to "we were too fast" has to
 * be older than the process that was too fast.
 *
 * The vocabulary is the point. Three shapes of refusal look alike over the wire
 * and mean completely different things:
 *
 * | `reason` | Observed | What it means | What to do |
 * | --- | --- | --- | --- |
 * | `throttled` | 429 or 503 **with** `Retry-After` | we asked too often, it told us how long | wait exactly that long |
 * | `degraded` | 5xx **without** a header | the service is unwell, not us | wait our own backoff, then try |
 * | `blocked` | 403, or 429 with no header | the shape of an address-level refusal | do not retry; a person must look |
 *
 * Only `throttled` is an instruction. Treating the other two as instructions is
 * how an install parks itself for a day over a five-minute outage, and treating
 * `degraded` as `throttled` is how an operator spends an evening tuning a pace
 * that was never the problem.
 */

import { db, tx } from "../db.js";
import { CONFIG } from "../config/index.js";
import type { ProviderErrorKind } from "../metadata/types.js";

export const PROVIDER_BLOCK_REASONS = ["throttled", "degraded", "blocked"] as const;
export type ProviderBlockReason = (typeof PROVIDER_BLOCK_REASONS)[number];

export interface ProviderBlock {
  readonly providerId: string;
  /** Epoch milliseconds; a value in the past is not a block. */
  readonly until: number;
  readonly reason: ProviderBlockReason;
  /** The status that produced it, for a person reading the history. */
  readonly status: number | null;
  readonly observedAt: string;
  /** The provider's own number, absent when the wait was ours. */
  readonly retryAfterMs: number | null;
}

interface BlockRow {
  provider_id: string;
  blocked_until: number;
  reason: string;
  status: number | null;
  observed_at: string;
  retry_after_ms: number | null;
}

function isReason(value: string): value is ProviderBlockReason {
  return (PROVIDER_BLOCK_REASONS as readonly string[]).includes(value);
}

function rowToBlock(row: BlockRow): ProviderBlock | null {
  if (!isReason(row.reason)) return null;
  return {
    providerId: row.provider_id,
    until: row.blocked_until,
    reason: row.reason,
    status: row.status,
    observedAt: row.observed_at,
    retryAfterMs: row.retry_after_ms,
  };
}

/**
 * The block in force for a provider, or null.
 *
 * An expired row is reported as absent rather than deleted: a read has no
 * business writing, and the next block replaces it through the same primary key.
 */
export function readProviderBlock(
  providerId: string,
  now: number = Date.now(),
): ProviderBlock | null {
  if (typeof providerId !== "string" || providerId.length === 0) return null;
  const row = db()
    .prepare("SELECT * FROM provider_blocks WHERE provider_id = ?")
    .get(providerId) as BlockRow | undefined;
  if (row === undefined) return null;
  const block = rowToBlock(row);
  if (block === null || block.until <= now) return null;
  return block;
}

/** Every block still in force, for a status route or a CLI listing. */
export function listProviderBlocks(now: number = Date.now()): ProviderBlock[] {
  const rows = db()
    .prepare("SELECT * FROM provider_blocks WHERE blocked_until_ms > epoch_ms(?) ORDER BY blocked_until_ms DESC")
    .all(now) as unknown as BlockRow[];
  return rows.map(rowToBlock).filter((block): block is ProviderBlock => block !== null);
}

/**
 * Record a block, keeping the later of the two when one is already in force.
 *
 * The `MAX` is what makes a repeated event harmless: three 503s in a row are
 * three observations of one incident, and the last one to arrive should not
 * shorten the wait the first one earned.
 */
export function recordProviderBlock(block: {
  providerId: string;
  until: number;
  reason: ProviderBlockReason;
  status?: number | null;
  retryAfterMs?: number | null;
  now?: number;
}): ProviderBlock {
  const now = block.now ?? Date.now();
  if (!Number.isFinite(block.until)) {
    throw new TypeError("a provider block needs a finite instant");
  }
  const observedAt = new Date(now).toISOString();
  tx(() => {
    db()
      .prepare(
        `INSERT INTO provider_blocks
           (provider_id, blocked_until_ms, reason, status, observed_at_ms, retry_after_ms)
         VALUES (?, ?, ?, ?, epoch_ms(?), ?)
         ON CONFLICT(provider_id) DO UPDATE SET
           blocked_until_ms = MAX(provider_blocks.blocked_until_ms, excluded.blocked_until_ms),
           reason = CASE
             WHEN excluded.blocked_until_ms >= provider_blocks.blocked_until_ms THEN excluded.reason
             ELSE provider_blocks.reason
           END,
           status = CASE
             WHEN excluded.blocked_until_ms >= provider_blocks.blocked_until_ms THEN excluded.status
             ELSE provider_blocks.status
           END,
           observed_at_ms = CASE
             WHEN excluded.blocked_until_ms >= provider_blocks.blocked_until_ms THEN excluded.observed_at_ms
             ELSE provider_blocks.observed_at_ms
           END,
           retry_after_ms = CASE
             WHEN excluded.blocked_until_ms >= provider_blocks.blocked_until_ms THEN excluded.retry_after_ms
             ELSE provider_blocks.retry_after_ms
           END`,
      )
      .run(
        block.providerId,
        Math.round(block.until),
        block.reason,
        block.status ?? null,
        observedAt,
        block.retryAfterMs ?? null,
      );
  });
  return {
    providerId: block.providerId,
    until: Math.round(block.until),
    reason: block.reason,
    status: block.status ?? null,
    observedAt,
    retryAfterMs: block.retryAfterMs ?? null,
  };
}

/**
 * Which of the three shapes a refusal was.
 *
 * The distinction lives here, beside the store, because the caller that records
 * a block and the reader that explains it must agree — and because it is the one
 * decision in this feature that is easy to get subtly wrong: a 503 *with* a
 * header is an instruction, a 503 *without* one is an outage.
 */
export function blockReasonFor(input: {
  kind: ProviderErrorKind;
  status: number | null;
  retryAfterMs: number | null;
}): ProviderBlockReason | null {
  if (input.kind === "missing" || input.kind === "unsupported" || input.kind === "auth") {
    // Not a block: a permanent answer, or a credential problem a wait cannot fix.
    return null;
  }
  if (input.retryAfterMs !== null && input.retryAfterMs > 0) return "throttled";
  if (input.status === 403) return "blocked";
  if (input.status === 429) return "blocked";
  if (input.status !== null && input.status >= 500) return "degraded";
  if (input.kind === "rate-limited") return "throttled";
  return "degraded";
}

/**
 * How long a block lasts, when the provider did not say.
 *
 * `degraded` and `blocked` have no header by definition, so the wait is ours:
 * the transport's `Retry-After` ceiling for an outage, and the same ceiling for a
 * ban because a longer guess is a self-inflicted outage.
 */
export function defaultBlockMs(reason: ProviderBlockReason): number {
  return reason === "degraded"
    ? CONFIG.provider.degradedBlockMs.default
    : CONFIG.provider.blockedBlockMs.default;
}
