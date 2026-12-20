/**
 * Admission caps for the wanted list.
 *
 * Two bounds per media type: a rolling 24-hour limit on newly admitted items
 * and a total limit on active items (`wanted`, `found`, `grabbed`). Ignored and
 * imported rows keep their history without occupying a total slot. Zero
 * disables either bound.
 *
 * The caps are pure over the existing items so the store stays the only writer
 * and the policy needs no separate ledger: `createdAt` already survives every
 * state change, and a deleted row simply stops counting toward the daily
 * window.
 */

import type { MediaType } from "../domain.js";
import { isActiveWantedState } from "../library/catalog.js";
import { MS_PER_DAY } from "../time.js";
import type { WantedItem } from "./types.js";

export interface WantedLimits {
  readonly maxPerDay: number;
  readonly maxTotal: number;
}

export type WantedCapKind = "daily" | "total";

export interface WantedCapRefusal {
  readonly id: string;
  readonly mediaType: MediaType;
  readonly reason: WantedCapKind;
  readonly limit: number;
  readonly used: number;
  readonly message: string;
}

export interface WantedCapacitySide {
  readonly limit: number;
  readonly used: number;
  /** Null when the cap is disabled (limit zero). */
  readonly remaining: number | null;
}

export interface WantedCapacity {
  readonly mediaType: MediaType;
  readonly daily: WantedCapacitySide;
  readonly total: WantedCapacitySide;
  readonly blockedBy: WantedCapKind | null;
}

export class WantedCapError extends Error {
  readonly code = "wanted-cap";
  readonly refusals: readonly WantedCapRefusal[];

  constructor(refusals: readonly WantedCapRefusal[]) {
    super(
      refusals.length === 1
        ? refusals[0]?.message ?? "wanted cap reached"
        : `wanted cap reached for ${String(refusals.length)} items`,
    );
    this.name = "WantedCapError";
    this.refusals = refusals;
  }
}

export function normaliseWantedLimits(limits: WantedLimits | undefined): WantedLimits {
  const maxPerDay = limits?.maxPerDay ?? 0;
  const maxTotal = limits?.maxTotal ?? 0;
  for (const [field, value] of [["maxPerDay", maxPerDay], ["maxTotal", maxTotal]] as const) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`${field} must be a non-negative integer`);
    }
  }
  return { maxPerDay, maxTotal };
}

function timestampOf(value: string, field: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new TypeError(`${field} is not a valid date: ${value}`);
  return parsed;
}

function withinDay(createdAt: string, now: number): boolean {
  const created = Date.parse(createdAt);
  return Number.isFinite(created) && created >= now - MS_PER_DAY;
}

export function activeWantedCount(
  items: readonly WantedItem[],
  mediaType: MediaType,
): number {
  return items.filter(
    (item) => item.mediaType === mediaType && isActiveWantedState(item.state),
  ).length;
}

export function recentWantedAdditions(
  items: readonly WantedItem[],
  mediaType: MediaType,
  at: string,
): number {
  const now = timestampOf(at, "at");
  return items.filter(
    (item) => item.mediaType === mediaType && withinDay(item.createdAt, now),
  ).length;
}

export function wantedCapacityOf(
  items: readonly WantedItem[],
  mediaType: MediaType,
  limits: WantedLimits,
  at: string,
): WantedCapacity {
  const normalised = normaliseWantedLimits(limits);
  const now = timestampOf(at, "at");
  const dailyUsed = items.filter(
    (item) => item.mediaType === mediaType && withinDay(item.createdAt, now),
  ).length;
  const totalUsed = activeWantedCount(items, mediaType);
  const dailyRemaining =
    normalised.maxPerDay > 0 ? Math.max(0, normalised.maxPerDay - dailyUsed) : null;
  const totalRemaining =
    normalised.maxTotal > 0 ? Math.max(0, normalised.maxTotal - totalUsed) : null;
  const blockedBy =
    totalRemaining === 0 ? "total" : dailyRemaining === 0 ? "daily" : null;
  return {
    mediaType,
    daily: { limit: normalised.maxPerDay, used: dailyUsed, remaining: dailyRemaining },
    total: { limit: normalised.maxTotal, used: totalUsed, remaining: totalRemaining },
    blockedBy,
  };
}

export function wantedCapRefusal(input: {
  readonly id: string;
  readonly mediaType: MediaType;
  readonly reason: WantedCapKind;
  readonly limit: number;
  readonly used: number;
}): WantedCapRefusal {
  const message =
    input.reason === "daily"
      ? `wanted daily cap of ${String(input.limit)} reached for ${input.mediaType} ` +
        `(${String(input.used)} added in the last 24 hours)`
      : `wanted total cap of ${String(input.limit)} reached for ${input.mediaType} ` +
        `(${String(input.used)} active items)`;
  return { ...input, message };
}
