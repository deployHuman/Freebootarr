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

import path from "node:path";
import { stateDir } from "../db.js";
import type { MediaType } from "../domain.js";
import {
  normaliseWantedLimits,
  wantedCapacityOf,
  type WantedCapacity,
  type WantedLimits,
} from "./limits.js";
import type {
  WantedBulkReport,
  WantedBulkSelection,
  WantedFilter,
  WantedItem,
  WantedItemInput,
  WantedQuality,
  WantedReason,
  WantedState,
} from "./types.js";
import { WantedBulk, type WantedBulkOptions } from "./store/bulk.js";
import type { WantedStoreContext } from "./store/context.js";
import { WantedFileStore, type WantedStoreRevision } from "./store/file.js";
import {
  WantedMutations,
  type WantedAddManyResult,
  type WantedAddResult,
} from "./store/mutations.js";
import { getWanted, listWanted, listWhereWanted, pageWanted } from "./store/queries.js";

export { inferWantedOrigin, wantedId } from "./store/identity.js";
export type { WantedBulkOptions, WantedStoreRevision, WantedAddManyResult, WantedAddResult };

export interface WantedStoreOptions {
  /** Defaults to `<stateDir>/wanted`. */
  directory?: string;
  /** Defaults to `items.json` inside the directory. */
  file?: string;
  clock?: () => string;
  /** Admission caps by media type; absent means uncapped. */
  limitsFor?: (mediaType: MediaType) => WantedLimits | undefined;
}

export class WantedStore {
  readonly file: string;
  private readonly clock: () => string;
  private readonly limitsFor: ((mediaType: MediaType) => WantedLimits | undefined) | undefined;
  private readonly persistence: WantedFileStore;
  private readonly mutations: WantedMutations;
  private readonly bulk: WantedBulk;
  private items: WantedItem[];

  constructor(options: WantedStoreOptions = {}) {
    const directory = options.directory ?? path.join(stateDir(), "wanted");
    this.file = options.file ?? path.join(directory, "items.json");
    this.clock = options.clock ?? (() => new Date().toISOString());
    this.limitsFor = options.limitsFor;
    this.persistence = new WantedFileStore(this.file);
    this.items = this.persistence.loadItems();
    const context: WantedStoreContext = {
      items: () => this.items,
      clock: () => this.clock(),
      limitsOf: (mediaType) => this.limitsOf(mediaType),
      capacity: (mediaType, at) => this.capacity(mediaType, at),
      commit: (items) => this.commit(items),
    };
    this.mutations = new WantedMutations(context);
    this.bulk = new WantedBulk(context);
  }

  private limitsOf(mediaType: MediaType): WantedLimits {
    return normaliseWantedLimits(this.limitsFor?.(mediaType));
  }

  /** The current cap usage for one media type, read from the stored items. */
  capacity(mediaType: MediaType, at: string = this.clock()): WantedCapacity {
    return wantedCapacityOf(this.items, mediaType, this.limitsOf(mediaType), at);
  }

  private commit(items: WantedItem[]): void {
    this.persistence.commit(items);
    this.items = items;
  }

  list(filter: WantedFilter = {}): WantedItem[] {
    return listWanted(this.items, filter);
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
    return listWhereWanted(this.items, predicate);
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
    return pageWanted(this.items, filter, limit, offset);
  }

  get(id: string): WantedItem | null {
    return getWanted(this.items, id);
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
    return this.persistence.revision();
  }

  add(input: WantedItemInput, actor: string): WantedAddResult {
    return this.mutations.add(input, actor);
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
    return this.mutations.addMany(inputs, actor);
  }

  setState(
    id: string,
    state: WantedState,
    reason: string | null,
    actor: string,
    reasonCode?: WantedReason | null,
  ): WantedItem | null {
    return this.mutations.setState(id, state, reason, actor, reasonCode);
  }

  /**
   * Set or clear one item's quality override. Clearing removes the field so
   * "absent means the media gate" stays the single representation.
   */
  setQuality(id: string, quality: WantedQuality | null, actor: string): WantedItem | null {
    return this.mutations.setQuality(id, quality, actor);
  }

  remove(id: string, actor: string): boolean {
    return this.mutations.remove(id, actor);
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
    return this.bulk.setState(selection, state, reason, actor, options);
  }

  /** Remove many items in one file write; the same preview/apply and refusal rules apply. */
  bulkRemove(
    selection: WantedBulkSelection,
    actor: string,
    options: WantedBulkOptions = {},
  ): WantedBulkReport {
    return this.bulk.remove(selection, actor, options);
  }
}
