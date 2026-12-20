import type { MediaType } from "../../domain.js";
import { appendEvent } from "../../events/stream.js";
import { isActiveWantedState } from "../../library/catalog.js";
import { MS_PER_DAY } from "../../time.js";
import { requireText } from "../../validators.js";
import {
  WantedCapError,
  wantedCapacityOf,
  wantedCapRefusal,
  type WantedCapRefusal,
  type WantedLimits,
} from "../limits.js";
import {
  WANTED_EVENT,
  WANTED_QUALITIES,
  canTransition,
  isWantedQuality,
  isWantedState,
  type WantedItem,
  type WantedItemInput,
  type WantedQuality,
  type WantedReason,
  type WantedState,
} from "../types.js";
import type { WantedStoreContext } from "./context.js";
import { copy, wantedItemFrom, withQuality, withStateChange } from "./item.js";

export interface WantedAddResult {
  item: WantedItem;
  /** False when the stable id already existed; the add is idempotent. */
  created: boolean;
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

export class WantedMutations {
  private readonly store: WantedStoreContext;

  constructor(store: WantedStoreContext) {
    this.store = store;
  }

  add(input: WantedItemInput, actor: string): WantedAddResult {
    const at = this.store.clock();
    const item = wantedItemFrom(input, at);
    const actorText = requireText(actor, "actor");
    const items = this.store.items();
    const existing = items.find((entry) => entry.id === item.id);
    if (existing !== undefined) return { item: copy(existing), created: false };

    const limits = this.store.limitsOf(item.mediaType);
    const capacity = wantedCapacityOf(items, item.mediaType, limits, at);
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

    this.store.commit([...items, item]);
    this.appendAdded(item, actorText);
    return { item: copy(item), created: true };
  }

  addMany(inputs: readonly WantedItemInput[], actor: string): WantedAddManyResult {
    const actorText = requireText(actor, "actor");
    const rawInputs: unknown = inputs;
    if (!Array.isArray(rawInputs)) throw new TypeError("items must be an array");
    const at = this.store.clock();
    const atMs = Date.parse(at);
    if (!Number.isFinite(atMs)) {
      throw new TypeError(`wanted store clock is not a valid date: ${at}`);
    }
    const prepared = inputs.map((input) => wantedItemFrom(input, at));
    const stored = this.store.items();
    const byId = new Map(stored.map((entry) => [entry.id, entry] as const));
    const limits = new Map<MediaType, WantedLimits>();
    const dailyUsed = new Map<MediaType, number>();
    const activeUsed = new Map<MediaType, number>();
    const seed = (mediaType: MediaType): void => {
      if (limits.has(mediaType)) return;
      const configured = this.store.limitsOf(mediaType);
      const capacity = wantedCapacityOf(stored, mediaType, configured, at);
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
      this.store.commit([...stored, ...pending]);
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

  setState(
    id: string,
    state: WantedState,
    reason: string | null,
    actor: string,
    reasonCode?: WantedReason | null,
  ): WantedItem | null {
    requireText(id, "id");
    if (!isWantedState(state)) throw new TypeError(`state is not a wanted state: ${String(state)}`);
    const actorText = requireText(actor, "actor");
    const items = this.store.items();
    const index = items.findIndex((entry) => entry.id === id);
    if (index === -1) return null;

    const current = items[index] as WantedItem;
    if (current.state === state) return copy(current);
    if (!canTransition(current.state, state)) {
      throw new RangeError(`cannot move wanted item ${id} from ${current.state} to ${state}`);
    }

    const at = this.store.clock();
    if (!isActiveWantedState(current.state) && isActiveWantedState(state)) {
      const capacity = this.store.capacity(current.mediaType, at);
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
    const updated = withStateChange(current, state, reason, reasonCode, at);
    this.store.commit(items.map((entry, position) => (position === index ? updated : entry)));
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

  setQuality(id: string, quality: WantedQuality | null, actor: string): WantedItem | null {
    requireText(id, "id");
    if (quality !== null && !isWantedQuality(quality)) {
      throw new TypeError(`quality must be one of ${WANTED_QUALITIES.join(", ")} or null`);
    }
    const actorText = requireText(actor, "actor");
    const items = this.store.items();
    const index = items.findIndex((entry) => entry.id === id);
    if (index === -1) return null;

    const current = items[index] as WantedItem;
    const previous = current.quality ?? null;
    if (previous === quality) return copy(current);

    const at = this.store.clock();
    const updated = withQuality(current, quality, at);
    this.store.commit(items.map((entry, position) => (position === index ? updated : entry)));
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
    const items = this.store.items();
    const item = items.find((entry) => entry.id === id);
    if (item === undefined) return false;

    const at = this.store.clock();
    this.store.commit(items.filter((entry) => entry.id !== id));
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
}
