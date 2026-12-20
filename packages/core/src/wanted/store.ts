/**
 * Wanted items, stored as one JSON file under the state directory.
 *
 * The decisions a run makes live in SQLite through `recordDecisions`; the
 * wanted list is deliberately not a migration. It is a small, human-inspectable
 * document written with the same tmp+rename discipline as a plugin bundle: a
 * crash leaves either the old file or the new one, never half of each.
 *
 * A corrupt file refuses to start. Silently resetting would turn "the store is
 * broken" into "everything we wanted disappeared", which is the one failure a
 * wanted list must not have. The error names the file and says why it stopped.
 *
 * Audit events go through `appendEvent`, so a wanted change appears in the
 * shared stream. The file write happens before the event: a failed audit is
 * loud, while an event for an item that was never persisted would be a lie in
 * the other direction.
 */

import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { stateDir } from "../db.js";
import { readJsonStoreFile } from "../fs/json-file.js";
import { MEDIA_TYPE_EXPECTATION, isMediaType, type MediaType } from "../domain.js";
import { optionalText, requireText } from "../validators.js";
import { appendEvent } from "../events.js";
import { catalogKeyOfWanted, isActiveWantedState } from "../library/catalog.js";
import { MS_PER_DAY } from "../time.js";
import {
  WantedCapError,
  normaliseWantedLimits,
  wantedCapacityOf,
  wantedCapRefusal,
  type WantedCapacity,
  type WantedCapRefusal,
  type WantedLimits,
} from "./limits.js";
import {
  WANTED_EVENT,
  WANTED_ORIGINS,
  WANTED_SCOPE,
  WANTED_QUALITIES,
  canTransition,
  isWantedOrigin,
  isWantedQuality,
  isWantedState,
  type WantedBulkEventItem,
  type WantedBulkRefusal,
  type WantedBulkReport,
  type WantedBulkSelection,
  type WantedFilter,
  type WantedItem,
  type WantedItemInput,
  type WantedOrigin,
  type WantedQuality,
  type WantedState,
} from "./types.js";

const FILE_VERSION = 1;

interface WantedFile {
  version: number;
  items: WantedItem[];
}

export interface WantedStoreOptions {
  /** Defaults to `<stateDir>/wanted`. */
  directory?: string;
  /** Defaults to `items.json` inside the directory. */
  file?: string;
  clock?: () => string;
  /** Admission caps by media type; absent means uncapped. */
  limitsFor?: (mediaType: MediaType) => WantedLimits | undefined;
}

export interface WantedAddResult {
  item: WantedItem;
  /** False when the stable id already existed; the add is idempotent. */
  created: boolean;
}

export interface WantedStoreRevision {
  readonly revision: string;
  /** False when the file exists but its identity could not be read. */
  readonly verifiable: boolean;
}

export interface WantedAddManyResult {
  /** Stored item for each accepted or already-existing input, in input order. */
  items: WantedItem[];
  /** How many of those wrote a new row; the rest already existed or were refused. */
  created: number;
  /** The ids this call wrote, so a caller can mark the inputs that landed. */
  createdIds: string[];
  /** New items held back by a daily or total wanted cap; nothing was written for them. */
  refused: WantedCapRefusal[];
}

export interface WantedBulkOptions {
  /** Default true: a bulk call previews unless the caller explicitly applies it. */
  readonly dryRun?: boolean;
}

/** Stable across runs, so the same release cannot be added twice. */
export function wantedId(domainId: string, subjectId: string): string {
  const digest = createHash("sha256")
    .update(`${domainId}\u0000${subjectId}`, "utf8")
    .digest("hex");
  return `wanted-${digest.slice(0, 24)}`;
}

/**
 * Items written before `origin` existed are classified by their run id: a
 * backfill run is named `backfill-…`, a null run is a person, and anything else
 * is a discovery run. New writes always carry the field explicitly.
 */
export function inferWantedOrigin(runId: string | null): WantedOrigin {
  if (runId === null) return "manual";
  return runId.startsWith("backfill-") ? "backfill" : "discovery";
}

function copy(item: WantedItem): WantedItem {
  return { ...item };
}

function withQuality(
  item: WantedItem,
  quality: WantedQuality | null,
  updatedAt: string,
): WantedItem {
  const { quality: _previous, ...rest } = item;
  return { ...rest, updatedAt, ...(quality === null ? {} : { quality }) };
}

function parseItem(value: unknown, index: number): WantedItem {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`items[${index}] must be an object`);
  }
  const raw = value as Record<string, unknown>;
  const mediaType = raw.mediaType;
  if (!isMediaType(mediaType)) {
    throw new TypeError(`items[${index}].mediaType is not a media type`);
  }
  const state = raw.state;
  if (!isWantedState(state)) {
    throw new TypeError(`items[${index}].state is not a wanted state`);
  }
  const runId = optionalText(raw.runId, `items[${index}].runId`);
  let origin: WantedOrigin;
  if (raw.origin === undefined || raw.origin === null) {
    origin = inferWantedOrigin(runId);
  } else if (isWantedOrigin(raw.origin)) {
    origin = raw.origin;
  } else {
    throw new TypeError(`items[${index}].origin is not a wanted origin`);
  }
  const item: WantedItem = {
    id: requireText(raw.id, `items[${index}].id`),
    domainId: requireText(raw.domainId, `items[${index}].domainId`),
    mediaType,
    subjectKind: requireText(raw.subjectKind, `items[${index}].subjectKind`),
    subjectId: requireText(raw.subjectId, `items[${index}].subjectId`),
    subjectName: requireText(raw.subjectName, `items[${index}].subjectName`),
    state,
    reason: optionalText(raw.reason, `items[${index}].reason`),
    createdAt: requireText(raw.createdAt, `items[${index}].createdAt`),
    updatedAt: requireText(raw.updatedAt, `items[${index}].updatedAt`),
    runId,
    origin,
  };
  let quality: WantedQuality | undefined;
  if (raw.quality !== undefined && raw.quality !== null) {
    if (!isWantedQuality(raw.quality)) {
      throw new TypeError(`items[${index}].quality is not a wanted quality override`);
    }
    quality = raw.quality;
  }
  const releaseDate = optionalText(raw.releaseDate, `items[${index}].releaseDate`);

  const expected = wantedId(item.domainId, item.subjectId);
  if (item.id !== expected) {
    throw new TypeError(`items[${index}].id ${item.id} does not match its domain and subject`);
  }
  return {
    ...item,
    ...(quality === undefined ? {} : { quality }),
    ...(releaseDate === null ? {} : { releaseDate }),
  };
}

/**
 * Validates one input and builds the item it names.
 *
 * Every field is checked before the item is built, so a batch can validate the
 * whole set before writing anything. `at` is the batch's clock reading; an
 * input may pin its own.
 */
function wantedItemFrom(input: WantedItemInput, at: string): WantedItem {
  const domainId = requireText(input.domainId, "domainId");
  const subjectId = requireText(input.subjectId, "subjectId");
  const mediaType: MediaType = input.mediaType;
  if (!isMediaType(mediaType)) throw new TypeError(`mediaType must be ${MEDIA_TYPE_EXPECTATION}`);
  const subjectKind = requireText(input.subjectKind, "subjectKind");
  const subjectName = requireText(input.subjectName, "subjectName");
  const state = input.state ?? "wanted";
  if (!isWantedState(state)) throw new TypeError(`state is not a wanted state: ${String(state)}`);
  const reason = optionalText(input.reason, "reason");
  const runId = optionalText(input.runId, "runId");
  if (input.origin !== undefined && !isWantedOrigin(input.origin)) {
    throw new TypeError(`origin must be one of ${WANTED_ORIGINS.join(", ")}`);
  }
  const origin = input.origin ?? inferWantedOrigin(runId);
  const quality = input.quality;
  if (quality !== undefined && !isWantedQuality(quality)) {
    throw new TypeError(`quality must be one of ${WANTED_QUALITIES.join(", ")}`);
  }
  const releaseDate = optionalText(input.releaseDate, "releaseDate");
  const createdAt = input.at ?? at;
  requireText(createdAt, "at");

  return {
    id: wantedId(domainId, subjectId),
    domainId,
    mediaType,
    subjectKind,
    subjectId,
    subjectName,
    state,
    reason,
    createdAt,
    updatedAt: createdAt,
    runId,
    origin,
    ...(quality === undefined ? {} : { quality }),
    ...(releaseDate === null ? {} : { releaseDate }),
  };
}

export class WantedStore {
  readonly file: string;
  private readonly clock: () => string;
  private readonly limitsFor: ((mediaType: MediaType) => WantedLimits | undefined) | undefined;
  private items: WantedItem[];

  constructor(options: WantedStoreOptions = {}) {
    const directory = options.directory ?? path.join(stateDir(), "wanted");
    this.file = options.file ?? path.join(directory, "items.json");
    this.clock = options.clock ?? (() => new Date().toISOString());
    this.limitsFor = options.limitsFor;
    this.items = this.load();
  }

  private limitsOf(mediaType: MediaType): WantedLimits {
    return normaliseWantedLimits(this.limitsFor?.(mediaType));
  }

  /** The current cap usage for one media type, read from the stored items. */
  capacity(mediaType: MediaType, at: string = this.clock()): WantedCapacity {
    return wantedCapacityOf(this.items, mediaType, this.limitsOf(mediaType), at);
  }

  private load(): WantedItem[] {
    let text: string;
    try {
      text = readJsonStoreFile(this.file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw new Error(
        `wanted store ${this.file} could not be read (${(error as Error).message}); ` +
          "refusing to start rather than silently resetting it",
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch (error) {
      throw new Error(
        `wanted store ${this.file} is corrupt: ${(error as Error).message}; ` +
          "refusing to start rather than silently resetting it",
      );
    }

    try {
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new TypeError("the file must contain an object");
      }
      const document = parsed as Record<string, unknown>;
      if (document.version !== FILE_VERSION) {
        throw new TypeError(`unsupported version ${String(document.version)}`);
      }
      if (!Array.isArray(document.items)) throw new TypeError("items must be an array");
      const items = document.items.map((entry, index) => parseItem(entry, index));
      const ids = new Set<string>();
      for (const item of items) {
        if (ids.has(item.id)) throw new TypeError(`items repeat id ${item.id}`);
        ids.add(item.id);
      }
      return items;
    } catch (error) {
      throw new Error(
        `wanted store ${this.file} is corrupt: ${(error as Error).message}; ` +
          "refusing to start rather than silently resetting it",
      );
    }
  }

  private commit(items: WantedItem[]): void {
    const directory = path.dirname(this.file);
    fs.mkdirSync(directory, { recursive: true });
    const document: WantedFile = { version: FILE_VERSION, items };
    const temporary = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, `${JSON.stringify(document, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
      fs.renameSync(temporary, this.file);
    } catch (error) {
      try {
        fs.unlinkSync(temporary);
      } catch {
        // The rename failed before the temporary file could be removed.
      }
      throw error;
    }
    this.items = items;
  }

  /** The items matching a filter, as internal references. */
  private matching(filter: WantedFilter): WantedItem[] {
    return this.items.filter(
      (item) =>
        (filter.domainId === undefined || item.domainId === filter.domainId) &&
        (filter.mediaType === undefined || item.mediaType === filter.mediaType) &&
        (filter.state === undefined || item.state === filter.state) &&
        (filter.scope === undefined ||
          filter.scope === WANTED_SCOPE.all ||
          (filter.scope === WANTED_SCOPE.active
            ? isActiveWantedState(item.state)
            : !isActiveWantedState(item.state))) &&
        (filter.catalogKey === undefined || catalogKeyOfWanted(item) === filter.catalogKey),
    );
  }

  list(filter: WantedFilter = {}): WantedItem[] {
    return this.matching(filter).map(copy);
  }

  /**
   * The items a caller-supplied predicate accepts, copied.
   *
   * The catalog's drawer asks about one key; mapping the whole list to the
   * catalog's shape and then filtering it copied every wanted item per open.
   * The predicate keeps that rule with its owner while the store still decides
   * what a copy means.
   */
  listWhere(predicate: (item: WantedItem) => boolean): WantedItem[] {
    return this.items.filter(predicate).map(copy);
  }

  /**
   * One page of the wanted list and the true total.
   *
   * The route copied every filtered item and then sliced. Only the page is
   * copied here; the total is the count of references, so a large list costs
   * one page of objects per request rather than the whole collection.
   */
  page(
    filter: WantedFilter,
    limit: number,
    offset: number,
  ): { items: WantedItem[]; total: number } {
    const matches = this.matching(filter);
    const start = Math.min(Math.max(offset, 0), matches.length);
    return {
      items: matches.slice(start, start + Math.max(limit, 0)).map(copy),
      total: matches.length,
    };
  }

  get(id: string): WantedItem | null {
    requireText(id, "id");
    const item = this.items.find((entry) => entry.id === id);
    return item === undefined ? null : copy(item);
  }

  /**
   * The store file's change signal.
   *
   * A commit writes a temporary file and renames it over `items.json`, so a
   * changed list has a new inode and new nanosecond timestamps. The catalog
   * projection compares this identity; it lives here because the file path is
   * this store's, not the catalog's.
   */
  revision(): WantedStoreRevision {
    try {
      const stats = fs.statSync(this.file, { bigint: true });
      return {
        revision:
          `v1:${stats.dev}:${stats.ino}:${stats.size}:` +
          `${stats.mtimeNs}:${stats.ctimeNs}`,
        verifiable: true,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { revision: "absent", verifiable: true };
      }
      return {
        revision: `unreadable:${(error as NodeJS.ErrnoException).code ?? "unknown"}`,
        verifiable: false,
      };
    }
  }

  add(input: WantedItemInput, actor: string): WantedAddResult {
    const at = this.clock();
    const item = wantedItemFrom(input, at);
    const actorText = requireText(actor, "actor");
    const existing = this.items.find((entry) => entry.id === item.id);
    if (existing !== undefined) return { item: copy(existing), created: false };

    const limits = this.limitsOf(item.mediaType);
    const capacity = wantedCapacityOf(this.items, item.mediaType, limits, at);
    if (isActiveWantedState(item.state) && capacity.total.remaining === 0) {
      throw new WantedCapError([
        wantedCapRefusal({
          id: item.id,
          mediaType: item.mediaType,
          reason: "total",
          limit: limits.maxTotal,
          used: capacity.total.used,
        }),
      ]);
    }
    if (capacity.daily.remaining === 0) {
      throw new WantedCapError([
        wantedCapRefusal({
          id: item.id,
          mediaType: item.mediaType,
          reason: "daily",
          limit: limits.maxPerDay,
          used: capacity.daily.used,
        }),
      ]);
    }

    this.commit([...this.items, item]);
    this.appendAdded(item, actorText);
    return { item: copy(item), created: true };
  }

  /**
   * Adds a batch, with one write for the whole set.
   *
   * The promotion loop of a discovery run adds one item per published release,
   * and every `add` rewrites the whole document: a run promoting a hundred
   * subjects wrote the file a hundred times, each copy larger than the last.
   * A batch validates every input before the first byte is written, so a bad
   * entry still leaves the store untouched, and it commits once.
   *
   * Idempotence is the same as `add`: an id that the store already holds is
   * returned unchanged and not counted as created, including one that another
   * input in the same batch produced first. A new item over the daily or active
   * total cap is not stored; it is returned in `refused` instead.
   */
  addMany(inputs: readonly WantedItemInput[], actor: string): WantedAddManyResult {
    const actorText = requireText(actor, "actor");
    const rawInputs: unknown = inputs;
    if (!Array.isArray(rawInputs)) throw new TypeError("items must be an array");
    const at = this.clock();
    const atMs = Date.parse(at);
    if (!Number.isFinite(atMs)) {
      throw new TypeError(`wanted store clock is not a valid date: ${at}`);
    }
    const prepared = inputs.map((input) => wantedItemFrom(input, at));
    const byId = new Map(this.items.map((entry) => [entry.id, entry] as const));
    const limits = new Map<MediaType, WantedLimits>();
    const dailyUsed = new Map<MediaType, number>();
    const activeUsed = new Map<MediaType, number>();
    const seed = (mediaType: MediaType): void => {
      if (limits.has(mediaType)) return;
      const configured = this.limitsOf(mediaType);
      const capacity = wantedCapacityOf(this.items, mediaType, configured, at);
      limits.set(mediaType, configured);
      dailyUsed.set(mediaType, capacity.daily.used);
      activeUsed.set(mediaType, capacity.total.used);
    };
    const pending: WantedItem[] = [];
    const items: WantedItem[] = [];
    const refused: WantedCapRefusal[] = [];
    for (const item of prepared) {
      const existing = byId.get(item.id);
      if (existing !== undefined) {
        items.push(copy(existing));
        continue;
      }
      seed(item.mediaType);
      const configured = limits.get(item.mediaType) as WantedLimits;
      const active = isActiveWantedState(item.state);
      const activeCount = activeUsed.get(item.mediaType) ?? 0;
      if (active && configured.maxTotal > 0 && activeCount >= configured.maxTotal) {
        refused.push(
          wantedCapRefusal({
            id: item.id,
            mediaType: item.mediaType,
            reason: "total",
            limit: configured.maxTotal,
            used: activeCount,
          }),
        );
        continue;
      }
      const dailyCount = dailyUsed.get(item.mediaType) ?? 0;
      if (configured.maxPerDay > 0 && dailyCount >= configured.maxPerDay) {
        refused.push(
          wantedCapRefusal({
            id: item.id,
            mediaType: item.mediaType,
            reason: "daily",
            limit: configured.maxPerDay,
            used: dailyCount,
          }),
        );
        continue;
      }
      byId.set(item.id, item);
      pending.push(item);
      items.push(copy(item));
      const created = Date.parse(item.createdAt);
      if (Number.isFinite(created) && created >= atMs - MS_PER_DAY) {
        dailyUsed.set(item.mediaType, dailyCount + 1);
      }
      if (active) activeUsed.set(item.mediaType, activeCount + 1);
    }

    if (pending.length > 0) {
      this.commit([...this.items, ...pending]);
      for (const item of pending) this.appendAdded(item, actorText);
    }
    return {
      items,
      created: pending.length,
      createdIds: pending.map((item) => item.id),
      refused,
    };
  }

  private appendAdded(item: WantedItem, actor: string): void {
    appendEvent({
      type: WANTED_EVENT.added,
      actor,
      at: item.createdAt,
      mediaType: item.mediaType,
      subjectKind: item.subjectKind,
      subjectId: item.subjectId,
      runId: item.runId,
      payload: { item },
    });
  }

  setState(id: string, state: WantedState, reason: string | null, actor: string): WantedItem | null {
    requireText(id, "id");
    if (!isWantedState(state)) throw new TypeError(`state is not a wanted state: ${String(state)}`);
    const actorText = requireText(actor, "actor");
    const index = this.items.findIndex((entry) => entry.id === id);
    if (index === -1) return null;

    const current = this.items[index] as WantedItem;
    if (current.state === state) return copy(current);
    if (!canTransition(current.state, state)) {
      throw new RangeError(`cannot move wanted item ${id} from ${current.state} to ${state}`);
    }

    const at = this.clock();
    if (!isActiveWantedState(current.state) && isActiveWantedState(state)) {
      const capacity = this.capacity(current.mediaType, at);
      if (capacity.total.remaining === 0) {
        throw new WantedCapError([
          wantedCapRefusal({
            id: current.id,
            mediaType: current.mediaType,
            reason: "total",
            limit: capacity.total.limit,
            used: capacity.total.used,
          }),
        ]);
      }
    }
    const updated: WantedItem = {
      ...current,
      state,
      reason: reason === null ? current.reason : reason,
      updatedAt: at,
    };
    this.commit(this.items.map((entry, position) => (position === index ? updated : entry)));
    appendEvent({
      type: WANTED_EVENT.stateChanged,
      actor: actorText,
      at,
      mediaType: updated.mediaType,
      subjectKind: updated.subjectKind,
      subjectId: updated.subjectId,
      runId: updated.runId,
      payload: { from: current.state, to: state, reason: updated.reason, item: updated },
    });
    return copy(updated);
  }

  /**
   * Set or clear one item's quality override. Clearing removes the field so
   * "absent means the media gate" stays the single representation.
   */
  setQuality(id: string, quality: WantedQuality | null, actor: string): WantedItem | null {
    requireText(id, "id");
    if (quality !== null && !isWantedQuality(quality)) {
      throw new TypeError(`quality must be one of ${WANTED_QUALITIES.join(", ")} or null`);
    }
    const actorText = requireText(actor, "actor");
    const index = this.items.findIndex((entry) => entry.id === id);
    if (index === -1) return null;

    const current = this.items[index] as WantedItem;
    const previous = current.quality ?? null;
    if (previous === quality) return copy(current);

    const at = this.clock();
    const updated = withQuality(current, quality, at);
    this.commit(this.items.map((entry, position) => (position === index ? updated : entry)));
    appendEvent({
      type: WANTED_EVENT.qualityChanged,
      actor: actorText,
      at,
      mediaType: updated.mediaType,
      subjectKind: updated.subjectKind,
      subjectId: updated.subjectId,
      runId: updated.runId,
      payload: { from: previous, to: quality, item: updated },
    });
    return copy(updated);
  }

  remove(id: string, actor: string): boolean {
    requireText(id, "id");
    const actorText = requireText(actor, "actor");
    const item = this.items.find((entry) => entry.id === id);
    if (item === undefined) return false;

    const at = this.clock();
    this.commit(this.items.filter((entry) => entry.id !== id));
    appendEvent({
      type: WANTED_EVENT.removed,
      actor: actorText,
      at,
      mediaType: item.mediaType,
      subjectKind: item.subjectKind,
      subjectId: item.subjectId,
      runId: item.runId,
      payload: { item },
    });
    return true;
  }

  private resolveBulkSelection(selection: WantedBulkSelection): {
    readonly matchedIds: readonly string[];
    readonly items: readonly WantedItem[];
    readonly missing: readonly WantedBulkRefusal[];
  } {
    if ("ids" in selection) {
      if (!Array.isArray(selection.ids) || selection.ids.length === 0) {
        throw new TypeError("ids must be a non-empty array");
      }
      const ids = [...new Set(selection.ids.map((id, index) => requireText(id, `ids[${index}]`)))];
      const items: WantedItem[] = [];
      const missing: WantedBulkRefusal[] = [];
      for (const id of ids) {
        const item = this.items.find((entry) => entry.id === id);
        if (item === undefined) {
          missing.push({ id, code: "not-found", message: `wanted item ${id} not found` });
        } else {
          items.push(item);
        }
      }
      return { matchedIds: ids, items, missing };
    }
    if (!("filter" in selection)) {
      throw new TypeError("a bulk selection needs ids or a filter");
    }
    const matched = this.matching(selection.filter);
    return {
      matchedIds: matched.map((item) => item.id),
      items: matched,
      missing: [],
    };
  }

  private appendBulkEvent(
    actor: string,
    report: WantedBulkReport,
    items: readonly WantedBulkEventItem[],
    reason: string | null,
    at: string,
  ): void {
    const first = items[0];
    const mediaType =
      first !== undefined && items.every((item) => item.mediaType === first.mediaType)
        ? first.mediaType
        : null;
    appendEvent({
      type: WANTED_EVENT.bulkApplied,
      actor,
      at,
      mediaType,
      payload: {
        action: report.action,
        state: report.state,
        reason,
        matched: report.matched,
        changed: report.changed,
        unchanged: report.unchanged,
        refused: report.refused,
        items,
        refusals: report.refusals,
      },
    });
  }

  /**
   * Move many items to one state in one file write and one clock reading.
   *
   * The default is a dry run so a bulk call is a preview unless the caller
   * explicitly applies it. Invalid transitions and missing ids are returned as
   * refusals while valid items still change; no item is silently dropped.
   */
  bulkSetState(
    selection: WantedBulkSelection,
    state: WantedState,
    reason: string | null,
    actor: string,
    options: WantedBulkOptions = {},
  ): WantedBulkReport {
    if (!isWantedState(state)) throw new TypeError(`state is not a wanted state: ${String(state)}`);
    const actorText = requireText(actor, "actor");
    const dryRun = options.dryRun !== false;
    const resolved = this.resolveBulkSelection(selection);
    const at = this.clock();
    const updates = new Map<string, WantedItem>();
    const changes: { readonly from: WantedState; readonly item: WantedItem }[] = [];
    const refusals: WantedBulkRefusal[] = [...resolved.missing];
    const targetActive = isActiveWantedState(state);
    const limitsByType = new Map<MediaType, WantedLimits>();
    const activeByType = new Map<MediaType, number>();
    const seedActive = (mediaType: MediaType): void => {
      if (activeByType.has(mediaType)) return;
      limitsByType.set(mediaType, this.limitsOf(mediaType));
      activeByType.set(mediaType, this.capacity(mediaType, at).total.used);
    };
    let unchanged = 0;

    for (const item of resolved.items) {
      if (item.state === state) {
        unchanged += 1;
        continue;
      }
      if (!canTransition(item.state, state)) {
        refusals.push({
          id: item.id,
          code: "invalid-transition",
          message: `cannot move wanted item ${item.id} from ${item.state} to ${state}`,
        });
        continue;
      }
      if (targetActive && !isActiveWantedState(item.state)) {
        seedActive(item.mediaType);
        const limits = limitsByType.get(item.mediaType) as WantedLimits;
        const active = activeByType.get(item.mediaType) ?? 0;
        if (limits.maxTotal > 0 && active >= limits.maxTotal) {
          refusals.push({
            id: item.id,
            code: "wanted-cap",
            message: wantedCapRefusal({
              id: item.id,
              mediaType: item.mediaType,
              reason: "total",
              limit: limits.maxTotal,
              used: active,
            }).message,
          });
          continue;
        }
        activeByType.set(item.mediaType, active + 1);
      }
      const updated: WantedItem = {
        ...item,
        state,
        reason: reason === null ? item.reason : reason,
        updatedAt: at,
      };
      updates.set(item.id, updated);
      changes.push({ from: item.state, item: updated });
    }

    const report: WantedBulkReport = {
      dryRun,
      action: "state",
      state,
      matched: resolved.matchedIds.length,
      changed: changes.length,
      unchanged,
      refused: refusals.length,
      changedIds: changes.map(({ item }) => item.id),
      refusals,
    };
    if (dryRun || (changes.length === 0 && refusals.length === 0)) return report;

    if (changes.length > 0) {
      this.commit(this.items.map((entry) => updates.get(entry.id) ?? entry));
    }
    this.appendBulkEvent(
      actorText,
      report,
      changes.map(({ from, item }) => ({
        id: item.id,
        subjectName: item.subjectName,
        subjectId: item.subjectId,
        domainId: item.domainId,
        mediaType: item.mediaType,
        fromState: from,
        toState: state,
      })),
      reason,
      at,
    );
    return report;
  }

  /** Remove many items in one file write; the same preview/apply and refusal rules apply. */
  bulkRemove(
    selection: WantedBulkSelection,
    actor: string,
    options: WantedBulkOptions = {},
  ): WantedBulkReport {
    const actorText = requireText(actor, "actor");
    const dryRun = options.dryRun !== false;
    const resolved = this.resolveBulkSelection(selection);
    const refusals: WantedBulkRefusal[] = [...resolved.missing];
    const removed = [...resolved.items];
    const report: WantedBulkReport = {
      dryRun,
      action: "delete",
      state: null,
      matched: resolved.matchedIds.length,
      changed: removed.length,
      unchanged: 0,
      refused: refusals.length,
      changedIds: removed.map((item) => item.id),
      refusals,
    };
    if (dryRun || (removed.length === 0 && refusals.length === 0)) return report;

    const at = this.clock();
    if (removed.length > 0) {
      const removedIds = new Set(report.changedIds);
      this.commit(this.items.filter((entry) => !removedIds.has(entry.id)));
    }
    this.appendBulkEvent(
      actorText,
      report,
      removed.map((item) => ({
        id: item.id,
        subjectName: item.subjectName,
        subjectId: item.subjectId,
        domainId: item.domainId,
        mediaType: item.mediaType,
        fromState: item.state,
        toState: null,
      })),
      null,
      at,
    );
    return report;
  }
}
