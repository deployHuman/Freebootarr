/**
 * qBittorrent's torrent rows and file entries translated into the download
 * client port's item shape.
 *
 * The adapter reports; it never decides. Seeding, deletion and retry policy
 * live above it, so an unknown state becomes `failed` with the client's own
 * word in `detail` rather than a guess at progress. qBittorrent v5 renamed
 * paused to stopped, and both spellings stay here because a fleet is never
 * upgraded at once.
 */

import { asRecord } from "../../json.js";
import {
  CLIENT_STATE,
  clientItem,
  type ClientFile,
  type ClientItem,
  type ClientState,
} from "../types.js";
import { asNumber, asString, clampUnit, nonNegative } from "../values.js";

const QUEUED_STATES = new Set([
  "queuedDL",
  "queuedUP",
  "metaDL",
  "forcedMetaDL",
  "checkingDL",
  "checkingUP",
  "checkingResumeData",
  "allocating",
]);

const TRANSFERRING_STATES = new Set([
  "downloading",
  "forcedDL",
  "stalledDL",
  "uploading",
  "forcedUP",
  "stalledUP",
]);

const STOPPED_STATES = new Set(["pausedDL", "pausedUP", "stoppedDL", "stoppedUP"]);

/** Words that mean "the payload is whole" once progress has reached 1. */
const COMPLETE_UPLOAD_STATES = new Set([
  "uploading",
  "stalledUP",
  "forcedUP",
  "pausedUP",
  "stoppedUP",
]);

function mapState(raw: string, progress: number): ClientState {
  if (progress >= 1 && COMPLETE_UPLOAD_STATES.has(raw)) return CLIENT_STATE.finished;
  if (QUEUED_STATES.has(raw)) return CLIENT_STATE.queued;
  if (TRANSFERRING_STATES.has(raw)) return CLIENT_STATE.downloading;
  if (STOPPED_STATES.has(raw)) return CLIENT_STATE.paused;
  // `error`, `missingFiles` and any word this adapter has never seen are all
  // failures: guessing "downloading" would hide a job that needs a decision.
  return CLIENT_STATE.failed;
}

export interface TorrentRow {
  readonly id: string;
  readonly hashes: ReadonlySet<string>;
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
  readonly category: string | null;
  readonly tags: readonly string[];
}

export function readTorrent(value: unknown): TorrentRow | null {
  const row = asRecord(value);
  if (row === null) return null;

  // `hash` is what every other qBittorrent endpoint accepts; the v1/v2 pair is
  // reported for hybrid torrents and any of the three may arrive in a magnet.
  const hashes: string[] = [];
  for (const candidate of [row["hash"], row["infohash_v1"], row["infohash_v2"]]) {
    const hash = asString(candidate)?.trim().toLowerCase() ?? "";
    if (hash.length > 0 && !hashes.includes(hash)) hashes.push(hash);
  }
  const [id] = hashes;
  // A listing entry with no hash cannot be looked up or removed, so it is not
  // a job this port can represent.
  if (id === undefined) return null;

  // qBittorrent reports tags as one comma-separated string.
  const tags = (asString(row["tags"]) ?? "")
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0);

  const rawState = asString(row["state"]) ?? "";
  const progress = clampUnit(asNumber(row["progress"]) ?? 0);
  const name = asString(row["name"])?.trim() ?? "";

  return {
    id,
    hashes: new Set(hashes),
    name: name.length > 0 ? name : id,
    state: mapState(rawState, progress),
    detail: rawState.length > 0 ? rawState : null,
    progress,
    sizeBytes: nonNegative(row["size"]) ?? nonNegative(row["total_size"]),
    bytesLeft: nonNegative(row["amount_left"]),
    seeds: nonNegative(row["num_seeds"]),
    peers: nonNegative(row["num_leechs"]),
    ratio: nonNegative(row["ratio"]),
    savePath: asString(row["save_path"]),
    contentPath: asString(row["content_path"]),
    category: asString(row["category"]),
    tags,
  };
}

export function torrentItem(row: TorrentRow): ClientItem {
  return clientItem({
    id: row.id,
    name: row.name,
    state: row.state,
    detail: row.detail,
    progress: row.progress,
    sizeBytes: row.sizeBytes,
    bytesLeft: row.bytesLeft,
    seeds: row.seeds,
    peers: row.peers,
    ratio: row.ratio,
    savePath: row.savePath,
    contentPath: row.contentPath,
    category: row.category,
    tags: row.tags,
    files: [],
  });
}

export function readTorrentFile(value: unknown): ClientFile | null {
  const record = asRecord(value);
  if (record === null) return null;
  const name = asString(record["name"])?.trim() ?? "";
  if (name.length === 0) return null;
  return {
    name,
    sizeBytes: nonNegative(record["size"]) ?? 0,
    progress: clampUnit(asNumber(record["progress"]) ?? 1),
  };
}
