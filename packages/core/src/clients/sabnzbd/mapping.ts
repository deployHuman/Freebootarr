/**
 * Queue and history mapping.
 *
 * SABnzbd pages both tables with `start`/`limit`. A job lives in exactly one
 * table, and the two report different status words, so each slot is mapped by
 * the table it came from. A response without its table is unusable, not an
 * empty client: an empty listing is how a job is called vanished, so it must
 * be provable.
 */

import { asRecord } from "../../json.js";
import { ClientError, clientItem, type ClientItem } from "../types.js";
import { asString, clampUnit, coerceNumber, joinedDetail, nonNegativeOf } from "../values.js";
import {
  isJobId,
  mapSabnzbdState,
  megabytes,
  sabCategory,
  stateFor,
  type SabPhase,
} from "./protocol.js";
import type { SabTransport } from "./transport.js";

/**
 * How many slots one `/api` page asks for. This is SABnzbd's paging contract
 * (`start`/`limit` on its JSON API), not this repository's list bound: the page
 * size a SQLite list route clamps to is `CONFIG.list`. A request bound, not a
 * preference: the caller receives the same list either way, so there is nothing
 * to tune and no settings row. SABnzbd's own default for history is its
 * configured `history_limit`, which is measured in a UI's page, not in what this
 * process can hold.
 */
export const SLOTS_PAGE_SIZE = 100;

/**
 * Ten pages of a hundred is 1,000 slots, which is how deep one refresh reads
 * SABnzbd's queue and history — a fact about that API's `start` offset, not a
 * copy of our list ceiling (`CONFIG.list.maxLimit`). A client that ignores
 * `start` (or has more rows than anyone asked for) stops here instead of paging
 * forever and returns the pages it has; a client replaying page one contributes
 * one page, because duplicates are dropped.
 */
export const SLOTS_MAX_PAGES = 10;

/**
 * The full queue and history listing.
 *
 * SABnzbd pages its history. `get(id)` is the exact lookup — the nzo_ids
 * filter — so a finished job outside this page is still observable by id and
 * is not mistaken for a deleted one.
 */
export async function listItems(transport: SabTransport): Promise<readonly ClientItem[]> {
  const [queue, history] = await Promise.all([
    readSlots(transport, "queue"),
    readSlots(transport, "history"),
  ]);
  return [...queue, ...history];
}

export async function getItem(
  transport: SabTransport,
  id: string,
): Promise<ClientItem | null> {
  const target = id.trim();
  if (!isJobId(target)) return null;
  // A job lives in exactly one table. Both lookups are filtered server-side
  // so a box with years of history costs the same as an empty one.
  for (const phase of ["queue", "history"] as const) {
    const items = await readSlots(transport, phase, { nzo_ids: target });
    const match = items.find((item) => item.id === target);
    if (match !== undefined) return match;
  }
  return null;
}

export async function findItemByName(
  transport: SabTransport,
  name: string,
): Promise<ClientItem | null> {
  const wanted = name.trim();
  if (wanted.length === 0) return null;
  for (const phase of ["queue", "history"] as const) {
    const items = await readSlots(transport, phase, { search: wanted });
    const match = items.find((item) => item.name === wanted);
    if (match !== undefined) return match;
  }
  return null;
}

async function readSlots(
  transport: SabTransport,
  phase: SabPhase,
  params: Readonly<Record<string, string | undefined>> = {},
): Promise<readonly ClientItem[]> {
  const items: ClientItem[] = [];
  // A client that ignores `start` re-serves page one; the id is the only
  // stable thing a slot has, so it is also the dedupe key.
  const seen = new Set<string>();
  const redact = (text: string): string => transport.redact(text);

  for (let page = 0; page < SLOTS_MAX_PAGES; page += 1) {
    const start = page * SLOTS_PAGE_SIZE;
    const body = await transport.call(
      phase,
      { ...params, start: String(start), limit: String(SLOTS_PAGE_SIZE) },
      { what: phase === "queue" ? "reading the queue" : "reading the history" },
    );
    const table = asRecord(body[phase]);
    // A response without the table is unusable, not an empty client: an empty
    // listing is how a job is called vanished, so it must be provable.
    if (table === null) {
      throw new ClientError("unavailable", `reading the ${phase}: the client sent no ${phase} table`);
    }
    const slots = table["slots"];
    if (!Array.isArray(slots)) {
      throw new ClientError("unavailable", `reading the ${phase}: the client sent no slots`);
    }

    for (const value of slots) {
      const item = phase === "queue" ? queueItem(value, redact) : historyItem(value, redact);
      if (item === null || seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }

    // A short page is the end. An exactly full page may be the last one when
    // the client reports the total, and the page cap ends the walk when it
    // does not (or when the client keeps replaying page one).
    if (slots.length < SLOTS_PAGE_SIZE) break;
    const total = coerceNumber(table["noofslots"]);
    if (total !== null && start + slots.length >= total) break;
  }

  return items;
}

export function queueItem(
  value: unknown,
  redact: (text: string) => string,
): ClientItem | null {
  const slot = asRecord(value);
  if (slot === null) return null;
  const id = asString(slot["nzo_id"])?.trim() ?? "";
  // A listing entry without an id cannot be looked up or removed, so it is
  // not a job this port can represent.
  if (id.length === 0) return null;

  const raw = asString(slot["status"])?.trim() ?? "";
  const name = asString(slot["filename"])?.trim() ?? "";

  return clientItem({
    id,
    name: name.length > 0 ? name : id,
    state: stateFor(mapSabnzbdState(raw, "queue")),
    detail: raw.length > 0 ? redact(raw) : null,
    progress: clampUnit((coerceNumber(slot["percentage"]) ?? 0) / 100),
    sizeBytes: megabytes(slot["mb"]),
    bytesLeft: megabytes(slot["mbleft"]),
    // Usenet downloads do not seed. `null` says the client has no such
    // figure; zero would say the job has no seeds, which is a torrent fact.
    seeds: null,
    peers: null,
    ratio: null,
    // The queue output carries no destination; only the history does.
    savePath: null,
    contentPath: null,
    category: sabCategory(slot["cat"]),
    // SABnzbd's `labels` are transient status flags (DUPLICATE, ENCRYPTED),
    // not job labels, and there is nowhere to plant our marker.
    tags: [],
    files: [],
  });
}

export function historyItem(
  value: unknown,
  redact: (text: string) => string,
): ClientItem | null {
  const slot = asRecord(value);
  if (slot === null) return null;
  const id = asString(slot["nzo_id"])?.trim() ?? "";
  if (id.length === 0) return null;

  const raw = asString(slot["status"])?.trim() ?? "";
  const name =
    (asString(slot["name"])?.trim() ?? "") || (asString(slot["nzb_name"])?.trim() ?? "");
  const failMessage = redact(asString(slot["fail_message"])?.trim() ?? "");
  const complete = raw === "Completed";
  const size = coerceNumber(slot["bytes"]);
  const downloaded = coerceNumber(slot["downloaded"]);
  const progress =
    complete
      ? 1
      : size !== null && size > 0 && downloaded !== null
        ? clampUnit(downloaded / size)
        : 0;
  const bytesLeft =
    complete ? 0 : size !== null && downloaded !== null ? Math.max(0, size - downloaded) : null;

  return clientItem({
    id,
    name: name.length > 0 ? name : id,
    state: stateFor(mapSabnzbdState(raw, "history")),
    detail: joinedDetail(raw, failMessage),
    progress,
    sizeBytes: nonNegativeOf(size),
    bytesLeft,
    seeds: null,
    peers: null,
    ratio: null,
    // `path` is the temporary destination, `storage` the final one; both are
    // the client's own paths and neither is resolved against a local root.
    savePath: asString(slot["path"]),
    contentPath: asString(slot["storage"]),
    category: sabCategory(slot["category"]),
    tags: [],
    files: [],
  });
}
