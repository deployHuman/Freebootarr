/**
 * rTorrent's flag-to-state mapping and row reader.
 *
 * rTorrent has no state word: every client state is derived from a handful of
 * flags and byte counts, and the derivation lives in `readTorrent` so the
 * client never guesses.
 */

import {
  V1_INFO_HASH_LENGTHS,
  normaliseTorrentHash,
} from "../torrent/hash.js";
import { CLIENT_STATE, type ClientFile, type ClientState } from "./types.js";
import { clampUnit, coerceNonNegative, coerceNumber } from "./values.js";

/**
 * The listing's fields, in the order the multicall returns them. `d.ratio` is
 * deliberately absent: its unit differs between rTorrent versions, so the
 * ratio is derived from `d.up.total / d.size_bytes` instead of trusting a
 * scaled integer.
 */
export const LIST_FIELDS = [
  "d.hash=",
  "d.name=",
  "d.is_active=",
  "d.complete=",
  "d.is_hash_checking=",
  "d.size_bytes=",
  "d.bytes_done=",
  "d.up.total=",
  "d.peers_complete=",
  "d.peers_connected=",
  "d.directory=",
  "d.custom1=",
  "d.message=",
] as const;

export interface RtorrentTorrent {
  readonly id: string;
  readonly name: string;
  readonly state: ClientState;
  readonly detail: string | null;
  readonly progress: number;
  readonly sizeBytes: number | null;
  readonly bytesLeft: number | null;
  readonly seeds: number | null;
  readonly peers: number | null;
  readonly ratio: number | null;
  readonly savePath: string | null;
  readonly contentPath: string | null;
  /** `d.custom1`, the customary rTorrent label, which is also the category. */
  readonly category: string | null;
  readonly tags: readonly string[];
  readonly files: readonly ClientFile[];
}

/** The id rTorrent accepts: its uppercase info hash, or nothing. */
export function rtorrentHash(id: string): string | null {
  return normaliseTorrentHash(id, V1_INFO_HASH_LENGTHS)?.toUpperCase() ?? null;
}

export function asText(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function flag(value: unknown): boolean {
  return coerceNumber(value) === 1;
}

function isErrorMessage(message: string): boolean {
  return /^error\b/i.test(message.trim());
}

/** Reads the fixed field order the multicall asked for. */
export function readTorrent(values: readonly unknown[]): RtorrentTorrent | null {
  const [
    hashValue,
    nameValue,
    activeValue,
    completeValue,
    checkingValue,
    sizeValue,
    doneValue,
    uploadedValue,
    seedsValue,
    peersValue,
    directoryValue,
    labelValue,
    messageValue,
  ] = values;

  const id = normaliseTorrentHash(asText(hashValue), V1_INFO_HASH_LENGTHS)?.toUpperCase() ?? "";
  if (id.length === 0) return null;

  const name = asText(nameValue)?.trim() ?? "";
  const active = flag(activeValue);
  const complete = flag(completeValue);
  const checking = flag(checkingValue);
  const size = coerceNonNegative(sizeValue);
  const done = coerceNonNegative(doneValue);
  const message = asText(messageValue)?.trim() ?? "";

  let state: ClientState;
  let word: string;
  if (checking) {
    state = CLIENT_STATE.queued;
    word = "hashing";
  } else if (active && complete) {
    state = CLIENT_STATE.finished;
    word = "seeding";
  } else if (active && !complete) {
    state = CLIENT_STATE.downloading;
    word = "downloading";
  } else if (isErrorMessage(message)) {
    state = CLIENT_STATE.failed;
    word = "stopped";
  } else if (complete) {
    state = CLIENT_STATE.finished;
    word = "stopped, complete";
  } else {
    state = CLIENT_STATE.paused;
    word = "stopped";
  }

  const progress = complete ? 1 : size !== null && size > 0 && done !== null ? clampUnit(done / size) : 0;
  const uploaded = coerceNonNegative(uploadedValue);
  const label = asText(labelValue)?.trim() ?? "";

  return {
    id,
    name: name.length > 0 ? name : id,
    state,
    detail: message.length > 0 ? message : word,
    progress,
    sizeBytes: size,
    bytesLeft: complete ? 0 : size !== null && done !== null ? Math.max(0, size - done) : null,
    seeds: coerceNonNegative(seedsValue),
    peers: coerceNonNegative(peersValue),
    // Derived rather than read from `d.ratio`, whose unit is version-specific.
    ratio: size !== null && size > 0 && uploaded !== null ? uploaded / size : null,
    savePath: asText(directoryValue),
    contentPath: null,
    category: label.length > 0 ? label : null,
    tags: label.length > 0 ? [label] : [],
    files: [],
  };
}
