/**
 * The query shapes and retention options for the diagnostic log.
 *
 * The SQL lives in `persist/logs-query.ts`; these interfaces are the public
 * surface, and the re-export below keeps `logs/index.ts` and every caller
 * unchanged. The list clamps stay in that module and read
 * `CONFIG.list.maxLimit`/`defaultLimit` from their one home in config.
 */

import type { LogLevel } from "./types.js";

export interface LogQuery {
  // Every field is a "maybe": a route reads it from a search param, and the
  // builder branches on `=== undefined`, so an explicit `undefined` is the same
  // query as an absent key.
  level?: LogLevel | undefined;
  minLevel?: LogLevel | undefined;
  module?: string | undefined;
  runId?: string | undefined;
  subjectId?: string | undefined;
  mediaType?: "music" | "movie" | "tv" | undefined;
  since?: string | undefined;
  until?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface LogCounts {
  byLevel: Record<string, number>;
  byModule: Record<string, number>;
  total: number;
}

export interface PruneLogsOptions {
  retentionDays?: number;
  maxRows?: number;
  now?: () => number;
  chunkSize?: number | undefined;
}

export { queryLogs, logCounts, pruneLogs } from "../persist/logs-query.js";
