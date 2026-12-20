/**
 * Adopting what a scan found: rows, never files.
 *
 * A person sees a preview and picks item ids. This module re-reads the
 * filesystem, proves the file is still the one the scan described, and writes a
 * library row with `origin = 'adopted'`. It never opens a media file for write,
 * never moves it and never deletes it.
 *
 * Idempotency is the schema's: a non-import row is unique on its path. Adopting
 * the same item twice returns the row the first call wrote (`created: false`),
 * and a path an import already owns is reported as `already-owned` rather than
 * duplicated. An item whose bytes changed since the scan is refused, because
 * what a person approved is what runs.
 */

import { promises as fs } from "node:fs";

import { EVENT_TYPE } from "../events/types.js";
import { appendEvent } from "../events/stream.js";
import { isWithinRoot } from "../import/guard.js";
import { insertAdoptedLibraryRows, selectLibraryRowByPath } from "../persist/library.js";
import { identityMatches } from "./file-identity.js";
import { libraryEntryFromRow } from "./index.js";
import { getLibraryScan, scanItemsById } from "./scan.js";
import type { LibraryEntry } from "./types.js";
import { SCAN_STATE, type LibraryScan, type LibraryScanItem } from "./scan-types.js";

export const ADOPT_REFUSALS = [
  "scan-not-found",
  "item-not-in-scan",
  "not-adoptable",
  "no-subject",
  "changed-since-scan",
  "outside-root",
] as const;
export type AdoptRefusal = (typeof ADOPT_REFUSALS)[number];

export interface LibraryAdoptRequest {
  readonly scanId: string;
  /** The item ids a person ticked; an empty list is a usage error. */
  readonly items: readonly number[];
  /** Defaults to true; a dry run validates and writes nothing. */
  readonly dryRun?: boolean;
  /** Defaults to now; a test pins the record. */
  readonly recordedAt?: string;
}

export type AdoptItemAction =
  | "adopted"
  | "would-adopt"
  | "already-adopted"
  | "already-owned"
  | "refused";

export const ADOPT_ITEM_ACTION = {
  adopted: "adopted",
  "would-adopt": "would-adopt",
  "already-adopted": "already-adopted",
  "already-owned": "already-owned",
  refused: "refused",
} as const satisfies Readonly<Record<AdoptItemAction, AdoptItemAction>>;

export interface AdoptItemOutcome {
  readonly itemId: number;
  readonly path: string;
  readonly mediaType: string;
  readonly action: AdoptItemAction;
  /** The row written or found for an `adopted`/`already-adopted` outcome. */
  readonly entry: LibraryEntry | null;
  /** What a dry run would write, so the preview is concrete. */
  readonly proposed: {
    readonly subjectKind: string;
    readonly subjectId: string;
    readonly subjectName: string;
    readonly quality: LibraryEntry["quality"];
  } | null;
  readonly code: AdoptRefusal | null;
  readonly message: string | null;
}

export interface LibraryAdoptResult {
  readonly scanId: string;
  readonly dryRun: boolean;
  readonly items: readonly AdoptItemOutcome[];
  readonly counts: {
    readonly adopted: number;
    readonly wouldAdopt: number;
    readonly alreadyOwned: number;
    readonly refused: number;
  };
}

export class LibraryAdoptRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LibraryAdoptRequestError";
  }
}

function refusalOf(
  item: LibraryScanItem,
  code: AdoptRefusal,
  message: string,
): AdoptItemOutcome {
  return {
    itemId: item.id,
    path: item.path,
    mediaType: item.mediaType,
    action: ADOPT_ITEM_ACTION.refused,
    entry: null,
    proposed: null,
    code,
    message,
  };
}



function insideAConfiguredRoot(
  scan: LibraryScan,
  mediaType: string,
  candidate: string,
): boolean {
  return scan.roots.some(
    (root) =>
      root.realPath !== null &&
      root.mediaType === mediaType &&
      isWithinRoot(root.realPath, candidate),
  );
}

async function validate(
  scan: LibraryScan,
  item: LibraryScanItem,
  recordedAt: string,
): Promise<{ readonly row: Parameters<typeof insertAdoptedLibraryRows>[0][number] } | AdoptItemOutcome> {
  if (item.confidence === "unmatched" || item.action !== "adopt") {
    return refusalOf(item, "not-adoptable", `the scan marked this item ${item.confidence}`);
  }
  if (item.subject === null) {
    return refusalOf(item, "no-subject", "the item has no matched subject");
  }
  if (!insideAConfiguredRoot(scan, item.mediaType, item.path)) {
    return refusalOf(item, "outside-root", "the item is not inside a root this scan walked");
  }

  const stat = await fs.lstat(item.path).catch(() => null);
  if (stat === null) {
    return refusalOf(item, "changed-since-scan", "the file is no longer readable at that path");
  }
  const real = await fs.realpath(item.path).catch(() => null);
  if (real === null) {
    return refusalOf(item, "changed-since-scan", "the file is no longer readable at that path");
  }
  if (!insideAConfiguredRoot(scan, item.mediaType, real)) {
    return refusalOf(item, "outside-root", "the item now resolves outside every root");
  }
  if (!identityMatches(stat, item.identity)) {
    return refusalOf(
      item,
      "changed-since-scan",
      "the file changed after the scan; rescan before adopting it",
    );
  }

  const quality = item.facts.quality;
  const components = item.facts.components;
  return {
    row: {
      recordedAt,
      decidedAt: null,
      decisionId: null,
      origin: "adopted",
      mediaType: item.mediaType,
      subjectKind: item.subject.kind,
      subjectId: item.subject.id,
      subjectName: item.subject.name,
      path: item.path,
      sizeBytes: stat.size,
      placedHow: "adopted",
      qualityJson: quality === null ? null : JSON.stringify(quality),
      componentsJson: components === null ? null : JSON.stringify(components),
      revisionJson: item.facts.revision === null ? null : JSON.stringify(item.facts.revision),
      updatedAt: null,
    },
  };
}

function proposedOf(item: LibraryScanItem): AdoptItemOutcome["proposed"] {
  return item.subject === null
    ? null
    : {
        subjectKind: item.subject.kind,
        subjectId: item.subject.id,
        subjectName: item.subject.name,
        quality: item.facts.quality,
      };
}

export async function adoptLibraryItems(
  request: LibraryAdoptRequest,
  options: { readonly recordedAt?: string } = {},
): Promise<LibraryAdoptResult> {
  if (typeof request !== "object" || request === null) {
    throw new LibraryAdoptRequestError("an adopt request must be an object");
  }
  if (typeof request.scanId !== "string" || request.scanId.length === 0) {
    throw new LibraryAdoptRequestError("scanId is required");
  }
  const rawItems: unknown = request.items;
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new LibraryAdoptRequestError("items must be a non-empty array of scan item ids");
  }
  const ids = [...new Set(request.items)];
  for (const id of ids) {
    if (!Number.isInteger(id) || id < 1) {
      throw new LibraryAdoptRequestError("every item id must be a positive integer");
    }
  }
  const scan = getLibraryScan(request.scanId);
  if (scan === null) throw new LibraryAdoptRequestError(`no scan ${request.scanId}`);
  if (scan.state === SCAN_STATE.running) {
    throw new LibraryAdoptRequestError("the scan is still running; adopt after it finishes");
  }

  const stored = scanItemsById(scan.id, ids);
  const byId = new Map(stored.map((item) => [item.id, item]));
  const recordedAt = options.recordedAt ?? request.recordedAt ?? new Date().toISOString();
  const dryRun = request.dryRun !== false;

  const outcomes: AdoptItemOutcome[] = [];
  const pending: { readonly item: LibraryScanItem; readonly row: Parameters<typeof insertAdoptedLibraryRows>[0][number] }[] = [];

  for (const id of ids) {
    const item = byId.get(id);
    if (item === undefined) {
      outcomes.push({
        itemId: id,
        path: "",
        mediaType: "",
        action: ADOPT_ITEM_ACTION.refused,
        entry: null,
        proposed: null,
        code: "item-not-in-scan",
        message: `scan ${scan.id} has no item ${id}`,
      });
      continue;
    }

    const existing = selectLibraryRowByPath(item.path);
    if (existing !== undefined) {
      const entry = libraryEntryFromRow(existing);
      outcomes.push({
        itemId: item.id,
        path: item.path,
        mediaType: item.mediaType,
        action:
          entry.origin === "adopted" ? ADOPT_ITEM_ACTION["already-adopted"] : ADOPT_ITEM_ACTION["already-owned"],
        entry,
        proposed: proposedOf(item),
        code: null,
        message:
          entry.origin === "adopted"
            ? null
            : `the path already belongs to a ${entry.origin} library row`,
      });
      continue;
    }

    const validated = await validate(scan, item, recordedAt);
    if ("action" in validated) {
      outcomes.push(validated);
      continue;
    }
    pending.push({ item, row: validated.row });
  }

  const written = dryRun ? [] : insertAdoptedLibraryRows(pending.map((entry) => entry.row));
  const writtenByPath = new Map(written.map((item) => [item.row.path, item]));

  for (const { item } of pending) {
    if (dryRun) {
      outcomes.push({
        itemId: item.id,
        path: item.path,
        mediaType: item.mediaType,
        action: ADOPT_ITEM_ACTION["would-adopt"],
        entry: null,
        proposed: proposedOf(item),
        code: null,
        message: null,
      });
      continue;
    }
    const result = writtenByPath.get(item.path);
    if (result === undefined) {
      outcomes.push(refusalOf(item, "changed-since-scan", "the row could not be written"));
      continue;
    }
    const entry = libraryEntryFromRow(result.row);
    outcomes.push({
      itemId: item.id,
      path: item.path,
      mediaType: item.mediaType,
      action: result.created ? ADOPT_ITEM_ACTION.adopted : ADOPT_ITEM_ACTION["already-adopted"],
      entry,
      proposed: proposedOf(item),
      code: null,
      message: null,
    });
    if (result.created) {
      appendEvent({
        type: EVENT_TYPE.libraryAdopted,
        actor: "core:library",
        at: recordedAt,
        mediaType: item.mediaType,
        subjectKind: item.subject?.kind ?? null,
        subjectId: item.subject?.id ?? null,
        payload: {
          scanId: scan.id,
          itemId: item.id,
          path: item.path,
          origin: "adopted",
        },
      });
    }
  }

  const count = (action: AdoptItemAction): number =>
    outcomes.filter((outcome) => outcome.action === action).length;

  return {
    scanId: scan.id,
    dryRun,
    items: outcomes,
    counts: {
      adopted: count(ADOPT_ITEM_ACTION.adopted),
      wouldAdopt: count(ADOPT_ITEM_ACTION["would-adopt"]),
      alreadyOwned: count(ADOPT_ITEM_ACTION["already-adopted"]) + count(ADOPT_ITEM_ACTION["already-owned"]),
      refused: count(ADOPT_ITEM_ACTION.refused),
    },
  };
}
