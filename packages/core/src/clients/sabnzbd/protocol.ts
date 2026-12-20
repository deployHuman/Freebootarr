/**
 * SABnzbd's vocabulary and field shapes.
 *
 * SABnzbd's words are split across two tables — the queue and the history
 * report different status sets, and the same word can mean different things in
 * each — so translation takes the table as an argument instead of guessing
 * from one flat list.
 */

import { CLIENT_STATE, type ClientState } from "../types.js";
import { asString, coerceNumber } from "../values.js";

/** Which of SABnzbd's two tables a status word came from. */
export type SabPhase = "queue" | "history";

const QUEUE_QUEUED: ReadonlySet<string> = new Set(["Queued", "Grabbing", "Propagating"]);
const QUEUE_DOWNLOADING: ReadonlySet<string> = new Set(["Downloading", "Fetching"]);
const QUEUE_PAUSED: ReadonlySet<string> = new Set(["Paused"]);

const HISTORY_FINISHED: ReadonlySet<string> = new Set(["Completed"]);
const HISTORY_FAILED: ReadonlySet<string> = new Set(["Failed"]);
const HISTORY_WORKING: ReadonlySet<string> = new Set([
  "Queued",
  "QuickCheck",
  "Verifying",
  "Repairing",
  "Fetching",
  "Extracting",
  "Moving",
  "Running",
]);

/**
 * SABnzbd's status words, translated.
 *
 * | SABnzbd | Table | Ours | Why |
 * | --- | --- | --- | --- |
 * | `Queued` | queue | `queued` | waiting for a download slot |
 * | `Grabbing` | queue | `queued` | the client is fetching/parsing the NZB; no payload yet |
 * | `Propagating` | queue | `queued` | deliberately delayed download, not a person's pause |
 * | `Downloading` | queue | `downloading` | articles are arriving |
 * | `Fetching` | queue | `downloading` | extra par2 articles are being downloaded |
 * | `Paused` | queue | `paused` | a person (or a category rule) stopped it |
 * | `Completed` | history | `finished` | the payload is whole and ready to import |
 * | `Failed` | history | `failed` | the client gave up; `fail_message` says why |
 * | `Queued`, `QuickCheck`, `Verifying`, `Repairing`, `Fetching`, `Extracting`, `Moving`, `Running` | history | `downloading` | post-processing: genuinely ambiguous |
 * | anything else | either | `unknown` | a word this adapter has never seen |
 *
 * The history words are ambiguous because the download has finished but the
 * payload is not importable yet: repair and unpack can fail, and calling them
 * `finished` would hand the importer files that are still moving. They stay
 * `downloading` — in progress from the port's point of view — with SABnzbd's
 * word in `detail`.
 *
 * `unknown` is a real answer, not a failure, and it is deliberately not one of
 * the five canonical states. The caller sees it from this function; an item
 * built from it goes to `failed` (the canonical state that waits for a
 * decision) and is never `finished`, because finishing starts an import of a
 * payload nobody proved whole.
 */
export function mapSabnzbdState(raw: string, phase: SabPhase): ClientState | "unknown" {
  const word = raw.trim();
  if (phase === "queue") {
    // The queue is what SABnzbd has not finished with, so no queue word can be
    // finished or failed: those live in the history table.
    if (QUEUE_QUEUED.has(word)) return CLIENT_STATE.queued;
    if (QUEUE_DOWNLOADING.has(word)) return CLIENT_STATE.downloading;
    if (QUEUE_PAUSED.has(word)) return CLIENT_STATE.paused;
    return "unknown";
  }
  if (HISTORY_FINISHED.has(word)) return CLIENT_STATE.finished;
  if (HISTORY_FAILED.has(word)) return CLIENT_STATE.failed;
  if (HISTORY_WORKING.has(word)) return CLIENT_STATE.downloading;
  return "unknown";
}

/**
 * The port has five states and `unknown` is not one of them. `failed` is the
 * state that waits for a decision, so an unreadable word lands there with
 * SABnzbd's own word in `detail`; it is never `finished`, which would start an
 * import of a payload nobody proved whole.
 */
export function stateFor(mapped: ClientState | "unknown"): ClientState {
  return mapped === "unknown" ? CLIENT_STATE.failed : mapped;
}

/** SABnzbd's delete endpoint reads these as "everything"; an id never means that. */
export const SPECIAL_DELETE_VALUES: ReadonlySet<string> = new Set([
  "all",
  "failed",
  "completed",
]);

/** SABnzbd's `mb` fields are strings in mebibytes; a rounded byte count is all it offers. */
export function megabytes(value: unknown): number | null {
  const mb = coerceNumber(value);
  return mb === null || mb < 0 ? null : Math.round(mb * 1024 * 1024);
}

/**
 * SABnzbd's own name for a category, or null for its Default.
 *
 * The Default category is spelled `*` in the API, which is a sentinel rather
 * than a folder name, so it is reported as "no category".
 */
export function sabCategory(value: unknown): string | null {
  const name = asString(value)?.trim() ?? "";
  return name.length === 0 || name === "*" ? null : name;
}

/**
 * Only one opaque token is ever forwarded to a delete or a lookup. A comma
 * list, an empty value or one of SABnzbd's special words could name more jobs
 * than the caller asked about, so none of them leaves the adapter.
 */
export function isJobId(value: string): boolean {
  if (value.length === 0 || value.length > 128) return false;
  if (SPECIAL_DELETE_VALUES.has(value.toLowerCase())) return false;
  return /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value);
}
