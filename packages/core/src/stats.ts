/**
 * The shapes of the read-only aggregates over the record.
 *
 * The queries live in `persist/stats.ts` because they execute SQL; these
 * interfaces are the public surface, and the re-export below keeps every
 * caller unchanged. Every number behind them is derived, not stored, so it
 * cannot drift from the rows it summarises.
 */

import type { Gate, MediaType, Outcome } from "./domain.js";

export interface CountedGate {
  gate: Gate;
  count: number;
}

export interface CountedReason {
  code: Gate;
  count: number;
}

export interface DecisionStats {
  total: number;
  byOutcome: Partial<Record<Outcome, number>>;
  byMediaType: Partial<Record<MediaType, number>>;
  /** Primary gate, the indexed column. */
  byGate: CountedGate[];
  /** Every reason from the failing tier, including non-primary ones. */
  byReasonCode: CountedReason[];
  latestAt: string | null;
  since: string | null;
}

export interface EventStats {
  total: number;
  latestId: number | null;
  latestAt: string | null;
}

export interface SystemInfo {
  schema: number;
  latestSchema: number;
  /**
   * Every migration this build ships. `applied` says whether this database has
   * it, by the runner's own rule: a migration at or below `user_version` is
   * applied, one above it is pending.
   */
  migrations: { version: number; name: string; applied: boolean }[];
  dbPath: string;
  stateDir: string;
  pending: boolean;
  /**
   * The SQLite library version the connection reports, or null when it cannot
   * answer. Optional because a consumer may gather the rest of the document
   * without a connection; `systemInfo()` always fills it.
   */
  sqliteVersion?: string | null;
}

export interface DecisionStatsOptions {
  since?: string | undefined;
  top?: number | undefined;
}

export { decisionStats, eventStats, systemInfo } from "./persist/stats.js";
