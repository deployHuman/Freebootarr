/**
 * The one metadata refresh that may be running in this process.
 *
 * The Library page's request-bound refresh and the scheduled job share this
 * slot, so a manual refresh clicked while a sweep is already running is
 * refused instead of walking the library a second time. The Library page reads
 * the same snapshot from `GET /api/library/metadata` to show an active run on
 * a fresh load, whichever surface started it.
 *
 * The snapshot is in memory only: an attempt lives with the process that owns
 * its request or timer, and a restart cannot inherit a half-finished sweep.
 */

import { randomUUID } from "node:crypto";
import type { MetadataRefreshProgress, MetadataRefreshSource } from "@freebootarr/core";

export type MetadataRefreshActivitySource = "request" | "job";
export type MetadataRefreshActivityPhase = "refresh" | "write";

export const METADATA_REFRESH_ACTIVITY_SOURCE = {
  request: "request",
  job: "job",
} as const satisfies Record<MetadataRefreshActivitySource, MetadataRefreshActivitySource>;

export const METADATA_REFRESH_ACTIVITY_PHASE = {
  refresh: "refresh",
  write: "write",
} as const satisfies Record<MetadataRefreshActivityPhase, MetadataRefreshActivityPhase>;

export const METADATA_REFRESH_RUNNING_CODE = "metadata-refresh-running";

export interface MetadataRefreshActivitySubject {
  readonly catalogKey: string;
  readonly mediaType: string;
  readonly name: string;
}

export interface MetadataRefreshActivityCounts {
  readonly local: number;
  readonly online: number;
  readonly review: number;
  readonly missing: number;
  readonly skipped: number;
  readonly errors: number;
}

export type MutableMetadataRefreshActivityCounts = {
  -readonly [K in keyof MetadataRefreshActivityCounts]: number;
};

const OUTCOME_FIELD: Record<MetadataRefreshSource, keyof MetadataRefreshActivityCounts> = {
  local: "local",
  online: "online",
  review: "review",
  missing: "missing",
  skipped: "skipped",
  error: "errors",
};

export interface MetadataRefreshActivityWriteCounts {
  readonly scanned: number;
  readonly written: number;
  readonly skipped: number;
  readonly refused: number;
  readonly failed: number;
}

export interface MetadataRefreshActivity {
  readonly id: string;
  readonly source: MetadataRefreshActivitySource;
  readonly startedAt: string;
  readonly phase: MetadataRefreshActivityPhase;
  readonly done: number;
  readonly total: number;
  readonly current: MetadataRefreshActivitySubject | null;
  readonly outcome: { readonly source: string | null; readonly state: string | null } | null;
  readonly counts: MetadataRefreshActivityCounts;
  readonly write: MetadataRefreshActivityWriteCounts | null;
}

export interface MetadataRefreshActivityInput {
  readonly source: MetadataRefreshActivitySource;
  readonly startedAt: string;
  readonly total: number;
}

export function emptyMetadataRefreshActivityCounts(): MutableMetadataRefreshActivityCounts {
  return { local: 0, online: 0, review: 0, missing: 0, skipped: 0, errors: 0 };
}

export function addMetadataRefreshOutcome(
  counts: MutableMetadataRefreshActivityCounts,
  source: MetadataRefreshProgress["source"] | null | undefined,
): void {
  if (source === null || source === undefined) return;
  counts[OUTCOME_FIELD[source]] += 1;
}

/** Copy the six outcome counters without the refresh report's scanned/written fields. */
export function pickMetadataRefreshCounts(
  counts: MetadataRefreshActivityCounts,
): MetadataRefreshActivityCounts {
  return {
    local: counts.local,
    online: counts.online,
    review: counts.review,
    missing: counts.missing,
    skipped: counts.skipped,
    errors: counts.errors,
  };
}

let active: MetadataRefreshActivity | null = null;
const waiters = new Set<() => void>();

function wakeWaiters(): void {
  for (const wake of [...waiters]) wake();
  waiters.clear();
}

export function currentMetadataRefreshActivity(): MetadataRefreshActivity | null {
  return active;
}

export function beginMetadataRefreshActivity(
  input: MetadataRefreshActivityInput,
): MetadataRefreshActivity | null {
  if (active !== null) return null;
  active = {
    id: randomUUID(),
    source: input.source,
    startedAt: input.startedAt,
    phase: METADATA_REFRESH_ACTIVITY_PHASE.refresh,
    done: 0,
    total: Math.max(0, input.total),
    current: null,
    outcome: null,
    counts: emptyMetadataRefreshActivityCounts(),
    write: null,
  };
  return active;
}

export function updateMetadataRefreshActivity(
  id: string,
  patch: Partial<Omit<MetadataRefreshActivity, "id" | "source" | "startedAt">>,
): void {
  if (active === null || active.id !== id) return;
  active = { ...active, ...patch };
}

export function endMetadataRefreshActivity(id: string): void {
  if (active === null || active.id !== id) return;
  active = null;
  wakeWaiters();
}

function waitForActivityRelease(signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted === true) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      waiters.delete(finish);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    waiters.add(finish);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

/**
 * Wait for another refresh to finish, then claim the slot.
 *
 * A scheduled tick should not fail because a person's refresh is halfway
 * through, so the job waits rather than skips; the job's abort signal ends the
 * wait if its timeout arrives first. A browser request uses the non-blocking
 * `beginMetadataRefreshActivity` and answers 409 instead.
 */
export async function acquireMetadataRefreshActivity(
  input: MetadataRefreshActivityInput,
  options: { readonly signal?: AbortSignal | undefined } = {},
): Promise<MetadataRefreshActivity | null> {
  for (;;) {
    if (options.signal?.aborted === true) return null;
    const activity = beginMetadataRefreshActivity(input);
    if (activity !== null) return activity;
    await waitForActivityRelease(options.signal);
  }
}
