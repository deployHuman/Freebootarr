/**
 * Tag repair: show the exact fields that differ from the scan's template, then
 * rewrite only those fields, only for a confirmed music match, only when the
 * operator has opted in, and only after a byte-identical backup exists.
 *
 * This module owns the policy; `tag-write.ts` owns the container bytes. A
 * preview never touches a file. An apply journals the planned change before the
 * write, finishes the row afterwards and leaves the backup named in the row so a
 * person can reverse one file without guessing where it came from.
 */

import { randomUUID } from "node:crypto";
import { promises as fs, type Stats } from "node:fs";
import path from "node:path";

import { CONFIG } from "../config/index.js";
import {
  OPERATION_ACTION,
  OPERATION_OUTCOME,
  type OperationAction,
  type OperationOutcome,
} from "../domain.js";
import { appendEvent } from "../events/stream.js";
import { EVENT_TYPE } from "../events/types.js";
import { copyFileExclusive } from "../fs/atomic.js";
import { lstatOrNullQuiet } from "../fs/lstat.js";
import { reserveHoldBackup } from "../import/hold-backup.js";
import { relativeWithin, TAG_REPAIR_HOLD_DIRECTORY } from "../import/target.js";
import { effectiveSettings } from "../settings.js";
import {
  finishTagWrite,
  insertTagWrite,
} from "../persist/library-tag-writes.js";
import { identityMatches } from "./file-identity.js";
import { rootFor } from "./roots.js";
import { getLibraryScan, scanItemsById } from "./scan.js";
import { SCAN_STATE, type LibraryScanItem } from "./scan-types.js";
import { readEmbeddedTags, tagReaderSupports } from "./tags.js";
import { TagWriteError, writeTags, type TagWriteChanges } from "./tag-write.js";
import { messageOf } from "../errors.js";

export const TAG_REPAIR_REFUSALS = [
  "item-not-in-scan",
  "not-music",
  "not-confirmed",
  "no-subject",
  "outside-root",
  "changed-since-scan",
  "unsupported-format",
  "unreadable-tags",
  "backup-failed",
  "write-failed",
] as const;
export type TagRepairRefusalCode = (typeof TAG_REPAIR_REFUSALS)[number];

export const TAG_REPAIR_GLOBAL_REFUSALS = [
  "scan-not-found",
  "scan-running",
  "items-required",
  "too-many-items",
  "tags-disabled",
  "confirm-required",
] as const;
export type TagRepairGlobalRefusalCode = (typeof TAG_REPAIR_GLOBAL_REFUSALS)[number];

export type TagRepairAction = OperationAction;
export type TagRepairOutcome = OperationOutcome;

export interface TagChange {
  readonly field: string;
  readonly before: string | null;
  readonly after: string;
}

export interface TagRepairItem {
  readonly itemId: number;
  readonly path: string;
  readonly format: string | null;
  readonly action: TagRepairAction;
  readonly outcome: TagRepairOutcome;
  readonly changes: readonly TagChange[];
  readonly backupPath: string | null;
  readonly code: TagRepairRefusalCode | "no-changes" | null;
  readonly message: string | null;
}

export interface TagRepairCounts {
  readonly planned: number;
  readonly written: number;
  readonly skipped: number;
  readonly refused: number;
  readonly failed: number;
}

export interface TagRepairResult {
  readonly runId: string;
  readonly scanId: string;
  readonly dryRun: boolean;
  readonly writeTags: boolean;
  readonly items: readonly TagRepairItem[];
  readonly counts: TagRepairCounts;
}

export interface TagRepairRequest {
  readonly scanId: string;
  /** Explicit item ids: a tag repair is never "everything in the scan" by accident. */
  readonly items: readonly number[];
  /** Defaults to true; a caller must say `false` to write. */
  readonly dryRun?: boolean;
  /** Must be `true` for a write, in addition to `dryRun: false`. */
  readonly confirm?: boolean;
}

export class TagRepairError extends Error {
  readonly code: TagRepairGlobalRefusalCode;

  constructor(code: TagRepairGlobalRefusalCode, message: string) {
    super(message);
    this.name = "TagRepairError";
    this.code = code;
  }
}

const MBID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIELD_ORDER = [
  ["TITLE", "title"],
  ["ALBUM", "release"],
  ["ALBUMARTIST", "albumartist"],
  ["TRACKNUMBER", "track"],
  ["DISCNUMBER", "disc"],
] as const;

function refusal(
  item: LibraryScanItem,
  code: TagRepairRefusalCode,
  message: string,
): TagRepairItem {
  return {
    itemId: item.id,
    path: item.path,
    format: formatOf(item.path),
    action: OPERATION_ACTION.refuse,
    outcome: OPERATION_OUTCOME.refused,
    changes: [],
    backupPath: null,
    code,
    message,
  };
}

function formatOf(file: string): string | null {
  const extension = path.extname(file).toLowerCase();
  return extension === "" ? null : extension.slice(1);
}

function targetValues(item: LibraryScanItem): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [key, field] of FIELD_ORDER) {
    const value = item.facts.template[field];
    if (value === undefined) continue;
    const text = String(value).trim();
    if (text.length === 0) continue;
    values[key] = text;
  }
  if (item.subject !== null && item.subject.kind === "release" && MBID.test(item.subject.id)) {
    values.MUSICBRAINZ_ALBUMID = item.subject.id.toLowerCase();
  }
  return values;
}

function differs(field: string, before: string | undefined, after: string): boolean {
  if (before === undefined) return true;
  return field === "MUSICBRAINZ_ALBUMID"
    ? before.toLowerCase() !== after.toLowerCase()
    : before !== after;
}

function changesFor(item: LibraryScanItem, tags: Readonly<Record<string, string>>): TagChange[] {
  const changes: TagChange[] = [];
  for (const [field, after] of Object.entries(targetValues(item))) {
    const before = tags[field];
    if (!differs(field, before, after)) continue;
    changes.push({ field, before: before ?? null, after });
  }
  return changes;
}

async function backupPathFor(root: string, filePath: string, stat: Stats): Promise<string> {
  return reserveHoldBackup({
    root,
    target: filePath,
    subdirectory: TAG_REPAIR_HOLD_DIRECTORY,
    label: "tag",
    fileNameOf: (relative) => `${path.basename(relative)}.${Math.floor(stat.mtimeMs)}`,
  });
}

async function makeBackup(file: string, backup: string): Promise<void> {
  await copyFileExclusive(file, backup);
}

function countsOf(items: readonly TagRepairItem[]): TagRepairCounts {
  return {
    planned: items.filter((item) => item.action === OPERATION_ACTION.write && item.outcome === OPERATION_OUTCOME.planned).length,
    written: items.filter((item) => item.outcome === OPERATION_OUTCOME.written).length,
    skipped: items.filter((item) => item.outcome === OPERATION_OUTCOME.skipped).length,
    refused: items.filter((item) => item.outcome === OPERATION_OUTCOME.refused).length,
    failed: items.filter((item) => item.outcome === OPERATION_OUTCOME.failed).length,
  };
}

function recordRefusal(
  runId: string,
  scanId: string,
  item: LibraryScanItem,
  planned: TagRepairItem,
  reason: string,
  backupPath: string | null,
): void {
  const row = insertTagWrite({
    runId,
    scanId,
    itemId: item.id,
    path: item.path,
    backupPath,
    changesJson: JSON.stringify(planned.changes),
    at: new Date().toISOString(),
  });
  finishTagWrite({ id: row.id, outcome: OPERATION_OUTCOME.refused, reason });
}

async function plan(item: LibraryScanItem): Promise<TagRepairItem> {
  if (item.mediaType !== "music") {
    return refusal(item, "not-music", "tag repair only rewrites music tags");
  }
  if (item.confidence !== "confirmed") {
    return refusal(item, "not-confirmed", `tag repair needs a confirmed match; this item is ${item.confidence}`);
  }
  if (item.subject === null) {
    return refusal(item, "no-subject", "the item has no matched subject");
  }
  if (!tagReaderSupports(item.path)) {
    return refusal(
      item,
      "unsupported-format",
      `tags cannot be rewritten in a ${formatOf(item.path) ?? "tagless"} file`,
    );
  }
  const stat = await lstatOrNullQuiet(item.path);
  if (stat === null || !identityMatches(stat, item.identity)) {
    return refusal(item, "changed-since-scan", "the file changed since the scan");
  }
  const embedded = await readEmbeddedTags(item.path, stat.size);
  if (embedded === null) {
    return refusal(item, "unreadable-tags", "the file's existing tags could not be read");
  }
  const changes = changesFor(item, embedded.fields);
  if (changes.length === 0) {
    return {
      itemId: item.id,
      path: item.path,
      format: formatOf(item.path),
      action: OPERATION_ACTION.skip,
      outcome: OPERATION_OUTCOME.skipped,
      changes: [],
      backupPath: null,
      code: "no-changes",
      message: null,
    };
  }
  return {
    itemId: item.id,
    path: item.path,
    format: formatOf(item.path),
    action: OPERATION_ACTION.write,
    outcome: OPERATION_OUTCOME.planned,
    changes,
    backupPath: null,
    code: null,
    message: null,
  };
}

async function apply(
  runId: string,
  scanId: string,
  root: string,
  item: LibraryScanItem,
  planned: TagRepairItem,
): Promise<TagRepairItem> {
  const stat = await lstatOrNullQuiet(item.path);
  if (stat === null || !identityMatches(stat, item.identity)) {
    const message = "the file changed after the preview";
    recordRefusal(runId, scanId, item, planned, message, null);
    return { ...planned, outcome: OPERATION_OUTCOME.refused, code: "changed-since-scan", message };
  }

  let backupPath: string;
  try {
    backupPath = await backupPathFor(root, item.path, stat);
    await makeBackup(item.path, backupPath);
  } catch (error) {
    const message = messageOf(error);
    recordRefusal(runId, scanId, item, planned, message, null);
    return { ...planned, outcome: OPERATION_OUTCOME.refused, code: "backup-failed", message };
  }

  const changes: TagWriteChanges = Object.fromEntries(
    planned.changes.map((change) => [change.field, change.after]),
  );
  const row = insertTagWrite({
    runId,
    scanId,
    itemId: item.id,
    path: item.path,
    backupPath,
    changesJson: JSON.stringify(planned.changes),
    at: new Date().toISOString(),
  });

  try {
    await writeTags(item.path, changes);
    finishTagWrite({ id: row.id, outcome: OPERATION_OUTCOME.written, reason: null });
    appendEvent({
      type: EVENT_TYPE.libraryTagsRepaired,
      actor: "library",
      mediaType: "music",
      subjectKind: item.subject?.kind ?? null,
      subjectId: item.subject?.id ?? null,
      runId,
      payload: {
        itemId: item.id,
        path: item.path,
        backupPath,
        changes: planned.changes,
      },
    });
    return { ...planned, outcome: OPERATION_OUTCOME.written, backupPath };
  } catch (error) {
    const message = messageOf(error);
    finishTagWrite({ id: row.id, outcome: OPERATION_OUTCOME.failed, reason: message });
    return {
      ...planned,
      outcome: OPERATION_OUTCOME.failed,
      backupPath,
      code: "write-failed",
      message,
    };
  }
}

export interface MusicTagWriteOptions {
  readonly runId: string;
  readonly root: string;
  readonly path: string;
  readonly catalogKey: string;
  readonly desired: Readonly<Record<string, string>>;
  readonly mode: "overwrite" | "fill-missing";
  readonly dryRun: boolean;
  readonly writeEnabled: boolean;
  readonly at: string;
  readonly subjectKind?: string | null;
  readonly subjectId?: string | null;
  readonly actor?: string;
}

export interface MusicTagWriteResult {
  readonly path: string;
  readonly action: TagRepairAction;
  readonly outcome: TagRepairOutcome;
  readonly changes: readonly TagChange[];
  readonly backupPath: string | null;
  readonly code: string | null;
  readonly message: string | null;
}

function sameTagValue(field: string, before: string | undefined, after: string): boolean {
  if (before === undefined) return false;
  if (field.startsWith("MUSICBRAINZ_")) return before.trim().toLowerCase() === after.trim().toLowerCase();
  return before.trim() === after.trim();
}

function canonicalChanges(
  existing: Readonly<Record<string, string>>,
  desired: Readonly<Record<string, string>>,
  mode: "overwrite" | "fill-missing",
): TagChange[] {
  const changes: TagChange[] = [];
  for (const [field, after] of Object.entries(desired)) {
    const before = existing[field];
    if (mode === "fill-missing" && before !== undefined && before.trim().length > 0) continue;
    if (sameTagValue(field, before, after)) continue;
    changes.push({ field, before: before ?? null, after });
  }
  return changes;
}

function tagRefusal(
  path: string,
  code: string,
  message: string,
  changes: readonly TagChange[] = [],
): MusicTagWriteResult {
  return {
    path,
    action: OPERATION_ACTION.refuse,
    outcome: OPERATION_OUTCOME.refused,
    changes,
    backupPath: null,
    code,
    message,
  };
}

/**
 * Plan and optionally write canonical music tags for one file.
 *
 * This is the enrichment path's single writer entry point, living beside the
 * scan repair so the backup, journal and `writeTags` call stay in one home.
 * It does not require a scan item: the journal row carries the catalog key.
 */
export async function writeCanonicalMusicTags(
  options: MusicTagWriteOptions,
): Promise<MusicTagWriteResult> {
  const extension = formatOf(options.path);
  if (!tagReaderSupports(options.path)) {
    return tagRefusal(
      options.path,
      "unsupported-format",
      `tags cannot be rewritten in a ${extension ?? "tagless"} file`,
    );
  }
  if (relativeWithin(options.root, options.path) === null) {
    return tagRefusal(options.path, "outside-root", `"${options.path}" is not inside "${options.root}"`);
  }
  const beforeStat = await lstatOrNullQuiet(options.path);
  if (beforeStat === null || !beforeStat.isFile()) {
    return tagRefusal(options.path, "unreadable-tags", "the file does not exist or is not a regular file");
  }
  const embedded = await readEmbeddedTags(options.path, beforeStat.size);
  if (embedded === null) {
    return tagRefusal(options.path, "unreadable-tags", "the file's existing tags could not be read");
  }
  const changes = canonicalChanges(embedded.fields, options.desired, options.mode);
  if (changes.length === 0) {
    return {
      path: options.path,
      action: OPERATION_ACTION.skip,
      outcome: OPERATION_OUTCOME.skipped,
      changes: [],
      backupPath: null,
      code: "no-changes",
      message: null,
    };
  }
  if (options.dryRun) {
    return {
      path: options.path,
      action: OPERATION_ACTION.write,
      outcome: OPERATION_OUTCOME.planned,
      changes,
      backupPath: null,
      code: null,
      message: null,
    };
  }
  if (!options.writeEnabled) {
    return tagRefusal(
      options.path,
      "tags-disabled",
      "music.write_tags is off; the canonical tag change was not written",
      changes,
    );
  }

  let backupPath: string;
  try {
    backupPath = await backupPathFor(options.root, options.path, beforeStat);
    await makeBackup(options.path, backupPath);
  } catch (error) {
    return tagRefusal(
      options.path,
      "backup-failed",
      messageOf(error),
      changes,
    );
  }
  const afterBackup = await lstatOrNullQuiet(options.path);
  if (
    afterBackup === null ||
    afterBackup.size !== beforeStat.size ||
    afterBackup.mtimeMs !== beforeStat.mtimeMs
  ) {
    return tagRefusal(options.path, "changed-since-scan", "the file changed before the write", changes);
  }
  const row = insertTagWrite({
    runId: options.runId,
    catalogKey: options.catalogKey,
    path: options.path,
    backupPath,
    changesJson: JSON.stringify(changes),
    at: options.at,
  });
  try {
    await writeTags(
      options.path,
      Object.fromEntries(changes.map((change) => [change.field, change.after])),
    );
    finishTagWrite({ id: row.id, outcome: OPERATION_OUTCOME.written, reason: null });
    appendEvent({
      type: EVENT_TYPE.libraryTagsRepaired,
      actor: options.actor ?? "library",
      mediaType: "music",
      subjectKind: options.subjectKind ?? null,
      subjectId: options.subjectId ?? null,
      runId: options.runId,
      at: options.at,
      payload: {
        source: "music-enrich",
        catalogKey: options.catalogKey,
        path: options.path,
        backupPath,
        changes,
      },
    });
    return {
      path: options.path,
      action: OPERATION_ACTION.write,
      outcome: OPERATION_OUTCOME.written,
      changes,
      backupPath,
      code: null,
      message: null,
    };
  } catch (error) {
    const message = messageOf(error);
    if (error instanceof TagWriteError) {
      await fs.rm(backupPath, { force: true });
      finishTagWrite({ id: row.id, outcome: OPERATION_OUTCOME.refused, reason: message });
      return {
        path: options.path,
        action: OPERATION_ACTION.refuse,
        outcome: OPERATION_OUTCOME.refused,
        changes,
        backupPath: null,
        code: error.code,
        message,
      };
    }
    finishTagWrite({ id: row.id, outcome: OPERATION_OUTCOME.failed, reason: message });
    return {
      path: options.path,
      action: OPERATION_ACTION.write,
      outcome: OPERATION_OUTCOME.failed,
      changes,
      backupPath,
      code: "write-failed",
      message,
    };
  }
}

/**
 * Preview or write one explicit set of scan items. A preview records nothing
 * and touches nothing; an apply refuses before the first item when the switch,
 * the confirmation or the item set is wrong.
 */
export async function repairLibraryTags(request: TagRepairRequest): Promise<TagRepairResult> {
  const scan = getLibraryScan(request.scanId);
  if (scan === null) throw new TagRepairError("scan-not-found", `no scan ${request.scanId}`);
  if (scan.state === SCAN_STATE.running) {
    throw new TagRepairError("scan-running", "a scan must finish before its items can be repaired");
  }
  const rawItems: unknown = request.items;
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new TagRepairError("items-required", "name the scan items to repair");
  }
  const ids = [...new Set(request.items)];
  if (ids.length > CONFIG.import.bulkTargetLimit.default) {
    throw new TagRepairError(
      "too-many-items",
      `a tag repair is limited to ${CONFIG.import.bulkTargetLimit.default} items at a time`,
    );
  }
  const settings = effectiveSettings();
  const dryRun = request.dryRun !== false;
  if (!dryRun && !settings.music.write_tags) {
    throw new TagRepairError(
      "tags-disabled",
      "music.write_tags is off; preview the repair or turn the switch on first",
    );
  }
  if (!dryRun && request.confirm !== true) {
    throw new TagRepairError("confirm-required", "a tag write needs confirm: true");
  }

  const found = scanItemsById(request.scanId, ids);
  const missing = ids.filter((id) => !found.some((item) => item.id === id));
  const runId = randomUUID();
  const items: TagRepairItem[] = [];
  const planned: { item: LibraryScanItem; result: TagRepairItem; root: string }[] = [];

  for (const id of missing) {
    items.push({
      itemId: id,
      path: "",
      format: null,
      action: OPERATION_ACTION.refuse,
      outcome: OPERATION_OUTCOME.refused,
      changes: [],
      backupPath: null,
      code: "item-not-in-scan",
      message: `scan ${request.scanId} has no item ${id}`,
    });
  }

  for (const item of found) {
    const result = await plan(item);
    items.push(result);
    if (result.action !== OPERATION_ACTION.write) continue;
    const root = rootFor(scan, item);
    if (root === null) {
      items[items.length - 1] = refusal(item, "outside-root", "the item is outside every root this scan walked");
      continue;
    }
    planned.push({ item, result, root: root.realPath });
  }

  if (dryRun) {
    return {
      runId,
      scanId: request.scanId,
      dryRun: true,
      writeTags: settings.music.write_tags,
      items,
      counts: countsOf(items),
    };
  }

  for (const entry of planned) {
    const applied = await apply(runId, request.scanId, entry.root, entry.item, entry.result);
    const index = items.indexOf(entry.result);
    if (index !== -1) items[index] = applied;
  }

  return {
    runId,
    scanId: request.scanId,
    dryRun: false,
    writeTags: settings.music.write_tags,
    items,
    counts: countsOf(items),
  };
}
