/**
 * The Overview read side.
 *
 * Every number is derived from rows other modules already write, never from a
 * stored counter. Trends use the same rows: decisions carry `at`, grabs and
 * imports carry epoch milliseconds, placements carry `recorded_at`, and wanted
 * items carry `createdAt`. A 30-day series therefore needs no new table — only
 * the operator's calendar day, which `Intl` resolves through `time.ts`.
 *
 * Single-writer only: this opens the process `db()` connection and never a
 * second one.
 */

import fs from "node:fs";
import { db } from "../db.js";
import {
  MEDIA_TYPES,
  OUTCOME,
  isMediaType,
  type MediaType,
} from "../domain.js";
import { tryParseJson } from "../json.js";
import { IMPORT_FILE_STATE, IMPORT_STATE } from "./imports.js";
import { LOG_LEVELS } from "../logs/types.js";
import { libraryRootFor } from "../media/index.js";
import { effectiveSettings } from "../settings.js";
import {
  shiftDayKey,
  zonedDayKey,
  zonedDayStartForKey,
} from "../time.js";
import { WantedStore } from "../wanted/store.js";
import {
  isDashboardWindow,
  type DashboardJobsSummary,
  type DashboardLogModule,
  type DashboardMediaAmount,
  type DashboardMediaSummary,
  type DashboardOptions,
  type DashboardRootView,
  type DashboardSummary,
  type DashboardWindowKey,
  type DashboardWindowView,
} from "../dashboard.js";
import { sqlPlaceholders } from "./chunks.js";

const WINDOW_DAYS: Readonly<Record<DashboardWindowKey, number>> = {
  today: 1,
  "7d": 7,
  "30d": 30,
};

const SERIES_DAYS = 30;
const TOP_LOG_MODULES = 6;

interface DecisionRow {
  at: string;
  media_type: string;
  outcome: string;
}

interface GrabRow {
  created_at: number;
  state: string;
}

interface ImportRow {
  id: string;
  created_at: number;
  state: string;
  placed_bytes: number;
  placed_files: number;
}

interface LibraryTotalRow {
  media_type: string;
  items: number;
  bytes: number;
}

interface LibraryAddedRow {
  recorded_at: string;
  media_type: string;
  size_bytes: number;
}

interface LogLevelRow {
  level: string;
  count: number;
}

interface LogModuleRow {
  module: string;
  level: string;
  count: number;
}

interface ScanRow {
  state: string;
  started_at: string;
  finished_at: string | null;
  roots_json: string;
  warnings_json: string;
}

interface MutableMediaSummary {
  evaluated: number;
  approved: number;
  filtered: number;
  discovered: number;
  wantedTotal: number;
  wantedByState: Record<string, number>;
  libraryItems: number;
  libraryBytes: number;
}

interface MutableMediaCounts {
  music: number;
  movie: number;
  tv: number;
}

interface MutableDay {
  day: string;
  decisions: MutableMediaCounts;
  approved: MutableMediaCounts;
  wantedAdded: MutableMediaCounts;
  libraryAdded: MutableMediaCounts;
  grabs: number;
  importsCommitted: number;
  importedBytes: number;
}

function mediaCounts(): MutableMediaCounts {
  return { music: 0, movie: 0, tv: 0 };
}

function mediaAmounts(): Record<MediaType, DashboardMediaAmount> {
  return {
    music: { items: 0, bytes: 0 },
    movie: { items: 0, bytes: 0 },
    tv: { items: 0, bytes: 0 },
  };
}

function emptyMediaSummary(): MutableMediaSummary {
  return {
    evaluated: 0,
    approved: 0,
    filtered: 0,
    discovered: 0,
    wantedTotal: 0,
    wantedByState: {},
    libraryItems: 0,
    libraryBytes: 0,
  };
}

function emptySeries(dayKeys: readonly string[]): MutableDay[] {
  return dayKeys.map((day) => ({
    day,
    decisions: mediaCounts(),
    approved: mediaCounts(),
    wantedAdded: mediaCounts(),
    libraryAdded: mediaCounts(),
    grabs: 0,
    importsCommitted: 0,
    importedBytes: 0,
  }));
}

function normalizeRoot(value: string): string {
  const trimmed = value.trim();
  return trimmed.length > 1 ? trimmed.replace(/\/+$/u, "") : trimmed;
}

function underRoot(path: string, root: string): boolean {
  if (path === root) return true;
  const prefix = root === "/" ? "/" : `${root}/`;
  return path.startsWith(prefix);
}

function diskSpaceAt(path: string): {
  accessible: boolean;
  freeBytes: number | null;
  totalBytes: number | null;
} {
  try {
    if (!fs.statSync(path).isDirectory()) {
      return { accessible: false, freeBytes: null, totalBytes: null };
    }
    const stats = fs.statfsSync(path);
    const blockSize = Number(stats.bsize);
    const free = Number(stats.bavail) * blockSize;
    const total = Number(stats.blocks) * blockSize;
    return {
      accessible: true,
      freeBytes: Number.isFinite(free) ? free : null,
      totalBytes: Number.isFinite(total) ? total : null,
    };
  } catch {
    return { accessible: false, freeBytes: null, totalBytes: null };
  }
}

function latestScanFor(rows: readonly ScanRow[], root: string): {
  lastScanAt: string | null;
  lastScanState: string | null;
  lastScanWarnings: number | null;
} {
  for (const row of rows) {
    const parsedRoots = tryParseJson(row.roots_json);
    if (!parsedRoots.ok || !Array.isArray(parsedRoots.value)) continue;
    const roots = parsedRoots.value;
    const matched = roots.some((entry) => {
      if (typeof entry !== "object" || entry === null || !("path" in entry)) return false;
      const entryPath = (entry as { path?: unknown }).path;
      return (
        typeof entryPath === "string" &&
        (underRoot(entryPath, root) || underRoot(root, entryPath))
      );
    });
    if (!matched) continue;
    const parsedWarnings = tryParseJson(row.warnings_json);
    const warnings =
      parsedWarnings.ok && Array.isArray(parsedWarnings.value) ? parsedWarnings.value.length : 0;
    return {
      lastScanAt: row.finished_at ?? row.started_at,
      lastScanState: row.state,
      lastScanWarnings: warnings,
    };
  }
  return { lastScanAt: null, lastScanState: null, lastScanWarnings: null };
}

function jobsSummary(
  input: DashboardOptions["jobs"],
  windowSinceMs: number,
): DashboardJobsSummary {
  if (input === undefined) {
    return { running: false, enabled: 0, failed: 0, jobs: [] };
  }
  const failed = input.runs.filter((run) => {
    if (run.status !== "failed" && run.status !== "timed-out") return false;
    const started = Date.parse(run.startedAt);
    return Number.isFinite(started) && started >= windowSinceMs;
  }).length;
  return {
    running: input.running,
    enabled: input.jobs.filter((job) => job.enabled).length,
    failed,
    jobs: input.jobs.map((job) => ({
      id: job.id,
      label: job.label,
      enabled: job.enabled,
      running: job.running,
      nextDue: job.nextDue,
      lastStatus: job.lastRun?.status ?? null,
      lastFinishedAt: job.lastRun?.finishedAt ?? null,
      lastError: job.lastRun?.error ?? null,
    })),
  };
}

export function dashboardSummary(options: DashboardOptions = {}): DashboardSummary {
  const connection = options.database ?? db();
  const windowKey = options.window ?? "today";
  if (!isDashboardWindow(windowKey)) {
    throw new RangeError(`window must be one of ${Object.keys(WINDOW_DAYS).join(", ")}`);
  }
  const now = options.now ?? new Date();
  const settings = effectiveSettings();
  const timeZone = options.timeZone ?? settings.general.timezone;
  const days = WINDOW_DAYS[windowKey];

  const todayKey = zonedDayKey(now, timeZone);
  const dayKeys: string[] = [];
  for (let offset = SERIES_DAYS - 1; offset >= 0; offset -= 1) {
    dayKeys.push(shiftDayKey(todayKey, -offset));
  }
  const dayIndex = new Map(dayKeys.map((day, index) => [day, index]));
  const windowStartKey = shiftDayKey(todayKey, -(days - 1));
  const windowStartIndex = dayIndex.get(windowStartKey) ?? 0;
  const seriesSince = zonedDayStartForKey(dayKeys[0] as string, timeZone).toISOString();
  const seriesSinceMs = Date.parse(seriesSince);
  const windowSince = zonedDayStartForKey(windowStartKey, timeZone).toISOString();
  const windowSinceMs = Date.parse(windowSince);

  const dayOf = (ms: number): number | undefined => {
    if (!Number.isFinite(ms)) return undefined;
    return dayIndex.get(zonedDayKey(ms, timeZone));
  };
  const dayOfIso = (iso: string): number | undefined => dayOf(Date.parse(iso));

  const series = emptySeries(dayKeys);
  const media = Object.fromEntries(
    MEDIA_TYPES.map((type) => [type, emptyMediaSummary()]),
  ) as Record<MediaType, MutableMediaSummary>;

  // Decisions: what was evaluated, accepted or filtered, per media and per day.
  const decisionRows = connection
    .prepare("SELECT at, media_type, outcome FROM decisions WHERE at_ms >= epoch_ms(?)")
    .all(seriesSince) as unknown as DecisionRow[];
  for (const row of decisionRows) {
    if (!isMediaType(row.media_type)) continue;
    const index = dayOfIso(row.at);
    if (index === undefined) continue;
    const day = series[index] as MutableDay;
    day.decisions[row.media_type] += 1;
    const accepted = row.outcome === OUTCOME.approved || row.outcome === OUTCOME.published;
    if (accepted) day.approved[row.media_type] += 1;
    if (index < windowStartIndex) continue;
    const summary = media[row.media_type];
    summary.evaluated += 1;
    if (accepted) summary.approved += 1;
    else summary.filtered += 1;
  }

  // Grabs and imports: day buckets from their epoch-millisecond timestamps.
  const grabRows = connection
    .prepare("SELECT created_at, state FROM grabs WHERE created_at_ms >= epoch_ms(?)")
    .all(seriesSinceMs) as unknown as GrabRow[];
  const grabs: { total: number; byState: Record<string, number> } = { total: 0, byState: {} };
  for (const row of grabRows) {
    const index = dayOf(Number(row.created_at));
    if (index === undefined) continue;
    (series[index] as MutableDay).grabs += 1;
    if (index < windowStartIndex) continue;
    grabs.total += 1;
    grabs.byState[row.state] = (grabs.byState[row.state] ?? 0) + 1;
  }

  const importRows = connection
    .prepare(
      `SELECT i.id AS id, i.created_at AS created_at, i.state AS state,
              COALESCE(SUM(CASE WHEN f.state = '${IMPORT_FILE_STATE.placed}'
                           THEN f.size_bytes ELSE 0 END), 0) AS placed_bytes,
              COALESCE(SUM(CASE WHEN f.state = '${IMPORT_FILE_STATE.placed}'
                           THEN 1 ELSE 0 END), 0) AS placed_files
         FROM imports i
         LEFT JOIN import_files f ON f.import_id = i.id
        WHERE i.created_at_ms >= epoch_ms(?)
        GROUP BY i.id`,
    )
    .all(seriesSinceMs) as unknown as ImportRow[];
  const imports: {
    total: number;
    byState: Record<string, number>;
    committed: number;
    failed: number;
    refused: number;
    files: number;
    bytes: number;
  } = { total: 0, byState: {}, committed: 0, failed: 0, refused: 0, files: 0, bytes: 0 };
  for (const row of importRows) {
    const index = dayOf(Number(row.created_at));
    if (index === undefined) continue;
    const placedBytes = Number(row.placed_bytes);
    const placedFiles = Number(row.placed_files);
    if (row.state === IMPORT_STATE.committed) {
      const day = series[index] as MutableDay;
      day.importsCommitted += 1;
      day.importedBytes += placedBytes;
    }
    if (index < windowStartIndex) continue;
    imports.total += 1;
    imports.byState[row.state] = (imports.byState[row.state] ?? 0) + 1;
    if (row.state === IMPORT_STATE.committed) {
      imports.committed += 1;
      imports.files += placedFiles;
      imports.bytes += placedBytes;
    } else if (row.state === IMPORT_STATE.failed) {
      imports.failed += 1;
    } else if (row.state === IMPORT_STATE.refused) {
      imports.refused += 1;
    }
  }

  // Library totals are all-time; additions use the same window as everything else.
  const libraryByMedia = mediaAmounts();
  const totalRows = connection
    .prepare(
      `SELECT media_type, COUNT(*) AS items, COALESCE(SUM(size_bytes), 0) AS bytes
         FROM library_entries
        GROUP BY media_type`,
    )
    .all() as unknown as LibraryTotalRow[];
  let libraryItems = 0;
  let libraryBytes = 0;
  for (const row of totalRows) {
    if (!isMediaType(row.media_type)) continue;
    const items = Number(row.items);
    const bytes = Number(row.bytes);
    libraryByMedia[row.media_type] = { items, bytes };
    const summary = media[row.media_type];
    summary.libraryItems = items;
    summary.libraryBytes = bytes;
    libraryItems += items;
    libraryBytes += bytes;
  }
  const addedRows = connection
    .prepare("SELECT recorded_at, media_type, size_bytes FROM library_entries WHERE recorded_at_ms >= epoch_ms(?)")
    .all(seriesSince) as unknown as LibraryAddedRow[];
  const libraryAdded: { items: number; bytes: number } = { items: 0, bytes: 0 };
  for (const row of addedRows) {
    if (!isMediaType(row.media_type)) continue;
    const index = dayOfIso(row.recorded_at);
    if (index === undefined) continue;
    const day = series[index] as MutableDay;
    day.libraryAdded[row.media_type] += 1;
    if (index < windowStartIndex) continue;
    libraryAdded.items += 1;
    libraryAdded.bytes += Number(row.size_bytes);
  }

  // Wanted items: live total per media and discovery additions in the window.
  const wantedItems = options.wantedItems ?? new WantedStore().list();
  for (const item of wantedItems) {
    if (!isMediaType(item.mediaType)) continue;
    const summary = media[item.mediaType];
    summary.wantedTotal += 1;
    summary.wantedByState[item.state] = (summary.wantedByState[item.state] ?? 0) + 1;
    const index = dayOfIso(item.createdAt);
    if (index === undefined) continue;
    const day = series[index] as MutableDay;
    day.wantedAdded[item.mediaType] += 1;
    if (index >= windowStartIndex) summary.discovered += 1;
  }

  const releases: { evaluated: number; approved: number; filtered: number } = {
    evaluated: 0,
    approved: 0,
    filtered: 0,
  };
  const mediaView = media as Record<MediaType, DashboardMediaSummary>;
  for (const type of MEDIA_TYPES) {
    const summary = mediaView[type];
    releases.evaluated += summary.evaluated;
    releases.approved += summary.approved;
    releases.filtered += summary.filtered;
  }

  // Logs are already day-stamped diagnostics; the window count is the health
  // signal and the module split says where to look first.
  const levelRows = connection
    .prepare("SELECT level, COUNT(*) AS count FROM logs WHERE at_ms >= epoch_ms(?) GROUP BY level")
    .all(windowSince) as unknown as LogLevelRow[];
  const byLevel: Record<string, number> = Object.fromEntries(
    LOG_LEVELS.map((level) => [level, 0]),
  );
  let logTotal = 0;
  for (const row of levelRows) {
    const count = Number(row.count);
    byLevel[row.level] = count;
    logTotal += count;
  }
  const errors = (byLevel.error ?? 0) + (byLevel.fatal ?? 0);
  const warnings = byLevel.warn ?? 0;
  const moduleRows = connection
    .prepare(
      `SELECT module, level, COUNT(*) AS count
         FROM logs
        WHERE at_ms >= epoch_ms(?) AND level IN ('warn', 'error', 'fatal')
        GROUP BY module, level`,
    )
    .all(windowSince) as unknown as LogModuleRow[];
  const moduleMap = new Map<string, { module: string; errors: number; warnings: number }>();
  for (const row of moduleRows) {
    const entry = moduleMap.get(row.module) ?? {
      module: row.module,
      errors: 0,
      warnings: 0,
    };
    if (row.level === "warn") entry.warnings += Number(row.count);
    else entry.errors += Number(row.count);
    moduleMap.set(row.module, entry);
  }
  const logModules: DashboardLogModule[] = [...moduleMap.values()]
    .sort(
      (left, right) =>
        right.errors - left.errors ||
        right.warnings - left.warnings ||
        left.module.localeCompare(right.module),
    )
    .slice(0, TOP_LOG_MODULES);

  // Mapped folders: configured roots with what Freebootarr manages under each
  // and what the filesystem reports. Bytes are managed placements, not a disk
  // walk — a hardlink is counted once per placement row.
  const rootMap = new Map<
    string,
    { path: string; kind: "library" | "download"; mediaTypes: MediaType[] }
  >();
  for (const type of MEDIA_TYPES) {
    const raw = normalizeRoot(libraryRootFor(type, settings));
    if (raw.length === 0) continue;
    const entry = rootMap.get(raw) ?? { path: raw, kind: "library", mediaTypes: [] };
    entry.mediaTypes.push(type);
    rootMap.set(raw, entry);
  }
  const downloadRoot = normalizeRoot(settings.import.download_root);
  if (downloadRoot.length > 0 && !rootMap.has(downloadRoot)) {
    rootMap.set(downloadRoot, { path: downloadRoot, kind: "download", mediaTypes: [] });
  }
  const scanRows = connection
    .prepare(
      `SELECT state, started_at, finished_at, roots_json, warnings_json
         FROM library_scans
        WHERE state IN ('done', 'failed', 'cancelled')
        ORDER BY COALESCE(finished_at_ms, started_at_ms) DESC
        LIMIT 50`,
    )
    .all() as unknown as ScanRow[];
  const storage: DashboardRootView[] = [];
  for (const root of rootMap.values()) {
    let items: number | null = null;
    let bytes: number | null = null;
    if (root.kind === "library" && root.mediaTypes.length > 0) {
      const placeholders = sqlPlaceholders(root.mediaTypes.length);
      const prefix = root.path === "/" ? "/" : `${root.path}/`;
      const row = connection
        .prepare(
          `SELECT COUNT(*) AS items, COALESCE(SUM(size_bytes), 0) AS bytes
             FROM library_entries
            WHERE media_type IN (${placeholders})
              AND (path = ? OR substr(path, 1, length(?)) = ?)`,
        )
        .get(...root.mediaTypes, root.path, prefix, prefix) as unknown as
        | { items: number; bytes: number }
        | undefined;
      items = Number(row?.items ?? 0);
      bytes = Number(row?.bytes ?? 0);
    }
    const disk = diskSpaceAt(root.path);
    const scan = root.kind === "library"
      ? latestScanFor(scanRows, root.path)
      : { lastScanAt: null, lastScanState: null, lastScanWarnings: null };
    storage.push({
      path: root.path,
      kind: root.kind,
      mediaTypes: root.mediaTypes,
      items,
      bytes,
      ...disk,
      ...scan,
    });
  }

  const windowView: DashboardWindowView = {
    key: windowKey,
    days,
    since: windowSince,
    until: now.toISOString(),
    timezone: timeZone,
  };

  return {
    generatedAt: now.toISOString(),
    window: windowView,
    releases,
    media: mediaView,
    grabs,
    imports,
    library: {
      items: libraryItems,
      bytes: libraryBytes,
      byMediaType: libraryByMedia,
      added: libraryAdded,
    },
    logs: {
      total: logTotal,
      errors,
      warnings,
      byLevel,
      modules: logModules,
    },
    jobs: jobsSummary(options.jobs, windowSinceMs),
    storage,
    series,
  };
}
