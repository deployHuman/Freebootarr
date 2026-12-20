/**
 * Parses the metadata refresh NDJSON stream.
 *
 * The stream is untrusted transport: every field is narrowed before it reaches
 * the progress view, and an unrecognised line is dropped rather than failing
 * the run.
 */

import { asNumberOr, asRecord } from "../../../lib/values";
import type { MetadataRefreshReport } from "../../../lib/types";
import type {
  RefreshCounts,
  RefreshSubject,
  RefreshWriteProgress,
} from "./metadataModel";

export type RefreshStreamLine =
  | {
      type: "started";
      id: string | null;
      total: number;
      catalogTotal: number;
      truncated: boolean;
    }
  | {
      type: "progress";
      phase: "start" | "done";
      done: number;
      total: number;
      current: RefreshSubject;
      counts: RefreshCounts;
      source: string | null;
      state: string | null;
    }
  | { type: "write"; write: RefreshWriteProgress }
  | { type: "report"; report: MetadataRefreshReport }
  | { type: "error"; message: string };

function countOf(value: unknown): number {
  return asNumberOr(value, 0);
}

function subjectOf(value: unknown): RefreshSubject | null {
  const record = asRecord(value);
  if (
    record === null ||
    typeof record.catalogKey !== "string" ||
    typeof record.mediaType !== "string" ||
    typeof record.name !== "string"
  ) {
    return null;
  }
  return {
    catalogKey: record.catalogKey,
    mediaType: record.mediaType,
    name: record.name,
  };
}

function countsOf(value: unknown): RefreshCounts {
  const record = asRecord(value);
  return {
    local: countOf(record?.local),
    online: countOf(record?.online),
    review: countOf(record?.review),
    missing: countOf(record?.missing),
    skipped: countOf(record?.skipped),
    errors: countOf(record?.errors),
  };
}

function writeProgressOf(value: unknown): RefreshWriteProgress | null {
  const record = asRecord(value);
  if (record === null) return null;
  return {
    scanned: countOf(record.scanned),
    written: countOf(record.written),
    skipped: countOf(record.skipped),
    refused: countOf(record.refused),
    failed: countOf(record.failed),
    pages: countOf(record.pages),
  };
}

export function asRefreshLine(value: unknown): RefreshStreamLine | null {
  const record = asRecord(value);
  if (record === null || typeof record.type !== "string") return null;
  if (record.type === "started") {
    return {
      type: "started",
      id: typeof record.id === "string" ? record.id : null,
      total: countOf(record.total),
      catalogTotal: countOf(record.catalogTotal),
      truncated: record.truncated === true,
    };
  }
  if (record.type === "progress") {
    const current = subjectOf(record.current);
    if (current === null || (record.phase !== "start" && record.phase !== "done")) return null;
    return {
      type: "progress",
      phase: record.phase,
      done: countOf(record.done),
      total: countOf(record.total),
      current,
      counts: countsOf(record.counts),
      source: typeof record.source === "string" ? record.source : null,
      state: typeof record.state === "string" ? record.state : null,
    };
  }
  if (record.type === "write") {
    const write = writeProgressOf(record.write);
    return write === null ? null : { type: "write", write };
  }
  if (record.type === "report") {
    const report = asRecord(record.report);
    if (report === null || !Array.isArray(report.items)) return null;
    return { type: "report", report: record.report as MetadataRefreshReport };
  }
  if (record.type === "error") {
    return {
      type: "error",
      message:
        typeof record.message === "string" && record.message.length > 0
          ? record.message
          : "The metadata refresh failed.",
    };
  }
  return null;
}
