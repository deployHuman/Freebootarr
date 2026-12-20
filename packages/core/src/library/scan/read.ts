import { CONFIG } from "../../config/index.js";
import {
  selectScanCount,
  selectScanItemRowsById,
  selectScanRow,
  selectScanRows,
  scanFromRow,
  scanItemFromRow,
  scanPage,
} from "../../persist/library-scan.js";
import type {
  LibraryScan,
  LibraryScanList,
  LibraryScanPage,
  LibraryScanQuery,
} from "../scan-types.js";

export function getLibraryScan(scanId: string): LibraryScan | null {
  const row = selectScanRow(scanId);
  return row === undefined ? null : scanFromRow(row);
}

export function getLibraryScanPage(
  scanId: string,
  query: LibraryScanQuery = {},
): LibraryScanPage | null {
  const scan = getLibraryScan(scanId);
  return scan === null ? null : scanPage(scan, query);
}

export function listLibraryScans(options: {
  readonly limit?: number;
  readonly offset?: number;
} = {}): LibraryScanList {
  const limit = Math.min(
    Math.max(Math.trunc(options.limit ?? CONFIG.list.defaultLimit.default), 1),
    CONFIG.list.maxLimit.default,
  );
  const offset = Math.max(Math.trunc(options.offset ?? 0), 0);
  const rows = selectScanRows(limit, offset);
  return {
    scans: rows.map(scanFromRow),
    page: { limit, offset, returned: rows.length, total: selectScanCount() },
  };
}

export function libraryScanCount(): number {
  return selectScanCount();
}

/**
 * The rows an adopt or organise references by id. Returning the stored rows
 * rather than the request's ids is the point: what a person approved is what
 * runs.
 */
export function scanItemsById(scanId: string, ids: readonly number[]) {
  return selectScanItemRowsById(scanId, ids).map(scanItemFromRow);
}
