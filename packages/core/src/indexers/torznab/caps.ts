/**
 * Capability negotiation and snapshot reads for Torznab/Newznab.
 *
 * The caps document is the source of truth for modes, limits and categories,
 * and a tracker id that the canonical map does not know is provenance, not a
 * policy input. The snapshot read wraps the process-wide last-known-good cache
 * so a rebuilt adapter reuses the previous document instead of refetching it.
 */

import type { CapsCache, IndexerCapsDocument } from "../caps-cache.js";
import { fromNewznabCategories } from "../categories.js";
import { firstChild, localName, type XmlElement } from "../xml.js";
import {
  indexerCapabilities,
  SEARCH_MODES,
  type IndexerCapabilities,
  type IndexerSearchModes,
  type SearchMode,
} from "../types.js";
import { invalidResponse } from "./errors.js";

export interface CapsSnapshot {
  readonly capabilities: IndexerCapabilities;
  /** The wire ids the caps document declared, for query filtering. */
  readonly declared: ReadonlySet<number>;
  readonly fetchedAt: number;
  /** The last refresh failed and this is the previous good document. */
  readonly stale: boolean;
  readonly lastError: string | null;
}

/** Newznab caps calls the music mode audio-search; Torznab uses both. */
const CAPS_MODE_ELEMENTS: Readonly<Record<SearchMode, readonly string[]>> = {
  search: ["search"],
  tv: ["tv-search"],
  movie: ["movie-search"],
  music: ["music-search", "audio-search"],
};

function positiveInteger(value: unknown): number | null {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function isAvailable(value: string | undefined): boolean {
  const normalised = (value ?? "").trim().toLowerCase();
  return normalised === "yes" || normalised === "true" || normalised === "1";
}

function collectNewznabCategories(element: XmlElement, into: Set<number>): void {
  for (const child of element.children) {
    const name = localName(child.name);
    if (name !== "category" && name !== "subcat") continue;
    const id = Number(child.attributes.id);
    if (Number.isInteger(id) && id > 0) into.add(id);
    collectNewznabCategories(child, into);
  }
}

export function parseCapsDocument(name: string, document: XmlElement): IndexerCapsDocument {
  const caps =
    localName(document.name).toLowerCase() === "caps"
      ? document
      : firstChild(document, "caps");
  if (caps === null) throw invalidResponse(`${name}: response is not a caps document`);
  if (firstChild(caps, "server") === null) {
    throw invalidResponse(`${name}: caps document has no server element`);
  }

  const limitsElement = firstChild(caps, "limits");
  const max = positiveInteger(limitsElement?.attributes.max) ?? 100;
  const fallbackDefault = Math.min(50, max);
  const declaredDefault = positiveInteger(limitsElement?.attributes.default);
  const def = Math.min(declaredDefault ?? fallbackDefault, max);

  const searching = firstChild(caps, "searching");
  const modes: Record<SearchMode, boolean> = {
    search: false,
    tv: false,
    movie: false,
    music: false,
  };
  const parameters = new Set<string>();
  const parametersByMode: Partial<Record<SearchMode, readonly string[]>> = {};
  let anyOffset = false;

  for (const mode of SEARCH_MODES) {
    let element: XmlElement | null = null;
    for (const elementName of CAPS_MODE_ELEMENTS[mode]) {
      element = searching === null ? null : firstChild(searching, elementName);
      if (element !== null) break;
    }
    if (element === null || !isAvailable(element.attributes.available)) continue;

    modes[mode] = true;
    const declaredParams = [
      ...new Set(
        (element.attributes.supportedParams ?? "")
          .split(",")
          .map((parameter) => parameter.trim().toLowerCase())
          .filter((parameter) => parameter.length > 0),
      ),
    ];
    parametersByMode[mode] = declaredParams;
    for (const parameter of declaredParams) parameters.add(parameter);
    if (declaredParams.includes("offset")) anyOffset = true;
  }

  const declared = new Set<number>();
  const categoriesElement = firstChild(caps, "categories");
  if (categoriesElement !== null) {
    collectNewznabCategories(categoriesElement, declared);
  }

  const capabilities = indexerCapabilities({
    modes: modes satisfies IndexerSearchModes,
    parameters: [...parameters],
    parametersByMode,
    limits: { max, default: def },
    categories: fromNewznabCategories([...declared]),
    pagination: anyOffset ? "offset" : "none",
  });

  return { capabilities, declared };
}

export interface CapsSnapshotRequest {
  readonly cache: CapsCache<IndexerCapsDocument>;
  readonly key: string;
  readonly now: number;
  readonly ttlMs: number;
  readonly force: boolean;
  readonly load: () => Promise<IndexerCapsDocument>;
}

export async function readCapsSnapshot(
  request: CapsSnapshotRequest,
): Promise<CapsSnapshot> {
  const read = request.force
    ? await request.cache.refresh(request.key, {
        now: request.now,
        load: request.load,
      })
    : await request.cache.get(request.key, {
        now: request.now,
        ttlMs: request.ttlMs,
        load: request.load,
      });

  return {
    capabilities: read.value.capabilities,
    declared: read.value.declared,
    fetchedAt: read.fetchedAt,
    stale: read.stale,
    lastError: read.lastError,
  };
}
