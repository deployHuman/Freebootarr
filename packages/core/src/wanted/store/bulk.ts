import type { MediaType } from "../../domain.js";
import { appendEvent } from "../../events/stream.js";
import { isActiveWantedState } from "../../library/catalog.js";
import { requireText } from "../../validators.js";
import { wantedCapRefusal, type WantedLimits } from "../limits.js";
import {
  WANTED_BULK_ACTION,
  WANTED_EVENT,
  canTransition,
  isWantedState,
  type WantedBulkEventItem,
  type WantedBulkRefusal,
  type WantedBulkReport,
  type WantedBulkSelection,
  type WantedItem,
  type WantedReason,
  type WantedState,
} from "../types.js";
import type { WantedStoreContext } from "./context.js";
import { withStateChange } from "./item.js";
import { matching } from "./queries.js";

export interface WantedBulkOptions {
  /** Default true: a bulk call previews unless the caller explicitly applies it. */
  readonly dryRun?: boolean;
  readonly reasonCode?: WantedReason | null;
}

export class WantedBulk {
  private readonly store: WantedStoreContext;

  constructor(store: WantedStoreContext) {
    this.store = store;
  }

  private resolveSelection(selection: WantedBulkSelection): {
    readonly matchedIds: readonly string[];
    readonly items: readonly WantedItem[];
    readonly missing: readonly WantedBulkRefusal[];
  } {
    if ("ids" in selection) {
      if (!Array.isArray(selection.ids) || selection.ids.length === 0) {
        throw new TypeError("ids must be a non-empty array");
      }
      const ids = [...new Set(selection.ids.map((id, index) => requireText(id, `ids[${index}]`)))];
      const items = this.store.items();
      const resolved: WantedItem[] = [];
      const missing: WantedBulkRefusal[] = [];
      for (const id of ids) {
        const item = items.find((entry) => entry.id === id);
        if (item === undefined) {
          missing.push({ id, code: "not-found", message: `wanted item ${id} not found` });
        } else {
          resolved.push(item);
        }
      }
      return { matchedIds: ids, items: resolved, missing };
    }
    if (!("filter" in selection)) {
      throw new TypeError("a bulk selection needs ids or a filter");
    }
    const matched = matching(this.store.items(), selection.filter);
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

  setState(
    selection: WantedBulkSelection,
    state: WantedState,
    reason: string | null,
    actor: string,
    options: WantedBulkOptions = {},
  ): WantedBulkReport {
    if (!isWantedState(state)) throw new TypeError(`state is not a wanted state: ${String(state)}`);
    const actorText = requireText(actor, "actor");
    const dryRun = options.dryRun !== false;
    const resolved = this.resolveSelection(selection);
    const at = this.store.clock();
    const updates = new Map<string, WantedItem>();
    const changes: { readonly from: WantedState; readonly item: WantedItem }[] = [];
    const refusals: WantedBulkRefusal[] = [...resolved.missing];
    const targetActive = isActiveWantedState(state);
    const limitsByType = new Map<MediaType, WantedLimits>();
    const activeByType = new Map<MediaType, number>();
    const seedActive = (mediaType: MediaType): void => {
      if (activeByType.has(mediaType)) return;
      limitsByType.set(mediaType, this.store.limitsOf(mediaType));
      activeByType.set(mediaType, this.store.capacity(mediaType, at).total.used);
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
      const updated = withStateChange(item, state, reason, options.reasonCode, at);
      updates.set(item.id, updated);
      changes.push({ from: item.state, item: updated });
    }

    const report: WantedBulkReport = {
      dryRun,
      action: WANTED_BULK_ACTION.state,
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
      this.store.commit(this.store.items().map((entry) => updates.get(entry.id) ?? entry));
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

  remove(
    selection: WantedBulkSelection,
    actor: string,
    options: WantedBulkOptions = {},
  ): WantedBulkReport {
    const actorText = requireText(actor, "actor");
    const dryRun = options.dryRun !== false;
    const resolved = this.resolveSelection(selection);
    const refusals: WantedBulkRefusal[] = [...resolved.missing];
    const removed = [...resolved.items];
    const report: WantedBulkReport = {
      dryRun,
      action: WANTED_BULK_ACTION.delete,
      state: null,
      matched: resolved.matchedIds.length,
      changed: removed.length,
      unchanged: 0,
      refused: refusals.length,
      changedIds: removed.map((item) => item.id),
      refusals,
    };
    if (dryRun || (removed.length === 0 && refusals.length === 0)) return report;

    const at = this.store.clock();
    if (removed.length > 0) {
      const removedIds = new Set(report.changedIds);
      this.store.commit(this.store.items().filter((entry) => !removedIds.has(entry.id)));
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
