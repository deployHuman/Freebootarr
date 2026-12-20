/**
 * A bounded backfill: turn a subject policy into wanted items.
 *
 * A policy says what should keep happening to a title; it does not itself ask
 * the engine to look for anything. A backfill run is the deliberate step that
 * reads `tracking = "all"` policies and creates the missing wanted item for
 * each one that is not owned and not already pursued. It is bounded and
 * paged: one run visits at most `limit` matching policies, returns where a
 * follow-up continues, and records nothing in a dry run.
 *
 * TV series need an episode inventory to know which episodes are missing, so
 * until that model exists a series policy is reported as skipped rather than
 * turned into a series-shaped wanted item the episode engine cannot consume.
 */

import type { MediaType } from "../domain.js";
import { catalogKeyOfWanted, type SubjectPolicyRecord } from "./catalog.js";
import {
  MOVIE_FEATURE_DOMAIN_ID,
  MUSIC_RELEASE_DOMAIN_ID,
  WANTED_REASON,
  WANTED_STATE,
  wantedId,
  type WantedAddManyResult,
  type WantedItem,
  type WantedItemInput,
} from "../wanted/index.js";

export interface LibraryBackfillOptions {
  readonly dryRun: boolean;
  readonly limit: number;
  readonly offset?: number | undefined;
  readonly mediaType?: MediaType | undefined;
  readonly catalogKeys?: readonly string[] | undefined;
  readonly runId?: string | undefined;
  readonly actor: string;
}

export interface LibraryBackfillDeps {
  /** Policies, optionally narrowed to one media type. */
  policies(mediaType?: MediaType): readonly SubjectPolicyRecord[];
  /** Every wanted item, including ignored and imported rows. */
  wanted(): readonly WantedItem[];
  /** Whether the catalogue already has at least one file for this key. */
  owned(catalogKey: string): boolean;
  /** Display name for a policy's subject, falling back to the key. */
  subjectName(policy: SubjectPolicyRecord): string;
  /** Whether acquisition is enabled for this media type. */
  acquisitionEnabled(mediaType: MediaType): boolean;
  /** Add a batch; the store owns the write and its audit events. */
  addWanted(inputs: readonly WantedItemInput[], actor: string): WantedAddManyResult;
}

export type LibraryBackfillAction = "would-create" | "created" | "exists" | "skipped";
export const LIBRARY_BACKFILL_ACTION = {
  "would-create": "would-create",
  created: "created",
  exists: "exists",
  skipped: "skipped",
} as const satisfies Readonly<Record<LibraryBackfillAction, LibraryBackfillAction>>;

export interface LibraryBackfillItem {
  readonly catalogKey: string;
  readonly mediaType: MediaType;
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly action: LibraryBackfillAction;
  readonly reason: string | null;
  readonly wantedId: string | null;
}

export interface LibraryBackfillReport {
  readonly dryRun: boolean;
  readonly scanned: number;
  readonly matched: number;
  readonly wouldCreate: number;
  readonly created: number;
  readonly skipped: number;
  readonly complete: boolean;
  readonly nextOffset: number | null;
  readonly items: readonly LibraryBackfillItem[];
}

interface PlannedItem {
  readonly policy: SubjectPolicyRecord;
  readonly input: WantedItemInput | null;
  readonly wantedId: string | null;
  readonly action: LibraryBackfillAction;
  readonly reason: string | null;
}

function inputFor(
  policy: SubjectPolicyRecord,
  name: string,
  runId: string | undefined,
): WantedItemInput | null {
  if (policy.mediaType === "movie") {
    return {
      domainId: MOVIE_FEATURE_DOMAIN_ID,
      mediaType: "movie",
      subjectKind: policy.subjectKind,
      subjectId: policy.subjectId,
      subjectName: name,
      state: WANTED_STATE.wanted,
      reason: "backfill",
      reasonCode: WANTED_REASON.backfill,
      origin: "backfill",
      ...(runId === undefined ? {} : { runId }),
    };
  }
  if (policy.mediaType === "music") {
    return {
      domainId: MUSIC_RELEASE_DOMAIN_ID,
      mediaType: "music",
      subjectKind: policy.subjectKind,
      subjectId: policy.subjectId,
      subjectName: name,
      state: WANTED_STATE.wanted,
      reason: "backfill",
      reasonCode: WANTED_REASON.backfill,
      origin: "backfill",
      ...(runId === undefined ? {} : { runId }),
    };
  }
  return null;
}

/**
 * Plan and, unless `dryRun`, add the missing wanted items for one bounded page.
 *
 * Only policies with `tracking = "all"` are candidates: `future` waits for new
 * releases rather than searching the past, and `never`/`owned` pursue nothing.
 */
export function runLibraryBackfill(
  deps: LibraryBackfillDeps,
  options: LibraryBackfillOptions,
): LibraryBackfillReport {
  const keys = options.catalogKeys === undefined ? null : new Set(options.catalogKeys);
  const matching = deps
    .policies(options.mediaType)
    .filter((policy) => policy.tracking === "all")
    .filter((policy) => keys === null || keys.has(policy.catalogKey))
    .sort((left, right) => left.catalogKey.localeCompare(right.catalogKey));

  const offset = Math.max(0, Math.trunc(options.offset ?? 0));
  const limit = Math.max(1, Math.trunc(options.limit));
  const page = matching.slice(offset, offset + limit);
  const wanted = deps.wanted();
  const planned: PlannedItem[] = [];

  for (const policy of page) {
    const name = deps.subjectName(policy);
    const skipped = (reason: string): PlannedItem => ({
      policy,
      input: null,
      wantedId: null,
      action: LIBRARY_BACKFILL_ACTION.skipped,
      reason,
    });

    if (!deps.acquisitionEnabled(policy.mediaType)) {
      planned.push(skipped("media-acquisition-disabled"));
      continue;
    }
    if (policy.mediaType === "tv") {
      planned.push(skipped("episode-inventory-required"));
      continue;
    }
    const input = inputFor(policy, name, options.runId);
    if (input === null) {
      planned.push(skipped("unsupported-media-type"));
      continue;
    }
    const id = wantedId(input.domainId, input.subjectId);
    const existing = wanted.find(
      (item) => item.id === id || catalogKeyOfWanted(item) === policy.catalogKey,
    );
    if (existing !== undefined) {
      planned.push({
        policy,
        input: null,
        wantedId: existing.id,
        action: LIBRARY_BACKFILL_ACTION.exists,
        reason: existing.state,
      });
      continue;
    }
    if (deps.owned(policy.catalogKey)) {
      planned.push(skipped("already-owned"));
      continue;
    }
    planned.push({
      policy,
      input,
      wantedId: id,
      action: LIBRARY_BACKFILL_ACTION["would-create"],
      reason: null,
    });
  }

  const toCreate = planned.filter((entry) => entry.input !== null);
  const wouldCreate = toCreate.length;
  let created = 0;
  const createdIds = new Set<string>();
  const refused = new Map<string, string>();
  if (!options.dryRun && toCreate.length > 0) {
    const result = deps.addWanted(
      toCreate.map((entry) => entry.input as WantedItemInput),
      options.actor,
    );
    created = result.created;
    for (const id of result.createdIds) createdIds.add(id);
    for (const entry of result.refused) refused.set(entry.id, entry.message);
  }

  const items = planned.map((entry): LibraryBackfillItem => {
    let action = entry.action;
    let reason = entry.reason;
    if (action === LIBRARY_BACKFILL_ACTION["would-create"] && !options.dryRun) {
      if (entry.wantedId !== null && createdIds.has(entry.wantedId)) {
        action = LIBRARY_BACKFILL_ACTION.created;
      } else if (entry.wantedId !== null && refused.has(entry.wantedId)) {
        action = LIBRARY_BACKFILL_ACTION.skipped;
        reason = refused.get(entry.wantedId) ?? "wanted-cap";
      } else {
        action = LIBRARY_BACKFILL_ACTION.exists;
      }
    }
    return {
      catalogKey: entry.policy.catalogKey,
      mediaType: entry.policy.mediaType,
      subjectKind: entry.policy.subjectKind,
      subjectId: entry.policy.subjectId,
      subjectName: deps.subjectName(entry.policy),
      action,
      reason,
      wantedId: entry.wantedId,
    };
  });

  const nextOffset = offset + page.length < matching.length ? offset + page.length : null;
  return {
    dryRun: options.dryRun,
    scanned: page.length,
    matched: matching.length,
    wouldCreate,
    created,
    skipped: items.filter(
      (item) =>
        item.action === LIBRARY_BACKFILL_ACTION.exists ||
        item.action === LIBRARY_BACKFILL_ACTION.skipped,
    ).length,
    complete: nextOffset === null,
    nextOffset,
    items,
  };
}
