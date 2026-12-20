/**
 * aria2 JSON-RPC adapter.
 *
 * Three facts shape this file. aria2 has no authentication of its own beyond a
 * shared secret that travels *inside* every call as `token:<secret>`, so a
 * wrong secret is a JSON fault with HTTP 200 rather than a 401, and it is
 * recognised by its wording. Its downloads live in three lists — active,
 * waiting and stopped — and only their union is the set of jobs the client
 * holds, so a listing merges them keyed by GID. And its vocabulary has six
 * words where the port has five: `removed` has no canonical twin, so it
 * collapses to `failed` rather than `finished`, because a removed download may
 * be partial and `finished` would invite the importer to take it whole. The
 * client's own word stays in `detail`.
 *
 * aria2 has no category, label or tag field. A category sent to this adapter
 * is logged and dropped, and `tags` is always empty; the GID returned by an
 * add is the identity the manager can correlate by, which is also why the add
 * lookup is duplicated here: a second add of one magnet would be a second job.
 *
 * The adapter reports; it never decides. Seeding, deletion and retry policy
 * live above it.
 */

import { CONFIG } from "../config/index.js";
import { DOWNLOAD_PROTOCOL, type DownloadProtocol } from "../domain.js";
import {
  createHttpClient,
  type HttpClient,
  type HttpResponse,
} from "../http/index.js";
import type { Logger } from "../logs/logger.js";
import { loggerFor } from "../logs/root.js";
import {
  CLIENT_STATE,
  ClientError,
  clientItem,
  type AddRequest,
  type AddResult,
  type ClientFile,
  type ClientItem,
  type ClientState,
  type DownloadClient,
  type RemoveOptions,
} from "./types.js";
import {
  assertTorrentPayload,
  clientEndpoint,
  clientTimeoutMs,
  translateHttpError,
} from "./transport.js";
import { asRecord } from "../json.js";
import {
  asString,
  clampUnit,
  coerceNonNegative,
  coerceNumber,
  parseClientJson,
  joinedDetail,
} from "./values.js";
import { infoHashFromMagnet, normaliseTorrentHash } from "../torrent/hash.js";
import { resolveDownloadDestination } from "../downloads/folders.js";

export interface Aria2Options {
  id?: string | undefined;
  /** e.g. `http://127.0.0.1:6800`; a path prefix is allowed for a proxy. */
  baseUrl: string;
  /** `--rpc-secret`; absent means the endpoint accepts unauthenticated calls. */
  secret?: string | undefined;
  /** Applied to `add()` unless the request names its own. */
  savePath?: string | undefined;
  timeoutMs?: number | undefined;
  fetch?: typeof fetch | undefined;
  /** Injectable so a test can pass `NOOP_LOGGER`; defaults to the process root. */
  logger?: Logger | undefined;
}

/** The shared transport's ceiling; referenced from config, never re-typed. */
export const DEFAULT_TIMEOUT_MS = CONFIG.http.timeoutMs.default;

const RPC_PATH = "/jsonrpc";

/**
 * One page of waiting and stopped results; older results are out of reach. The
 * remote's contract — aria2's `tellWaiting`/`tellStopped` take an offset and a
 * count — not this repository's list bound (`CONFIG.list`).
 */
const PAGE_SIZE = 1000;

const MAX_ID = 2 ** 31 - 1;

/**
 * The fields read for every listing row. `files` is deliberately absent: a
 * file manifest is the import path's cost, so only `get()` asks for it.
 */
const LIST_KEYS = [
  "gid",
  "status",
  "totalLength",
  "completedLength",
  "uploadLength",
  "numSeeders",
  "connections",
  "dir",
  "infoHash",
  "bittorrent",
  "errorCode",
  "errorMessage",
] as const;

/** `get()` is the import path, so it pays for the file manifest. */
const GET_KEYS = [...LIST_KEYS, "files"] as const;

/** The dedupe scan needs identity only: the hash, the GID and the URIs. */
const SCAN_KEYS = ["gid", "status", "infoHash", "files"] as const;

/** Words aria2 uses for a download that a call can stop. */
const STOPPABLE = new Set(["active", "waiting", "paused"]);

/**
 * aria2's six words, collapsed to the port's five.
 *
 * | aria2 | Ours | Why |
 * | --- | --- | --- |
 * | `active` | `downloading` | bytes are arriving |
 * | `waiting` | `queued` | in the queue, not started |
 * | `paused` | `paused` | a person paused it |
 * | `complete` | `finished` | the payload is whole |
 * | `error` | `failed` | needs a decision |
 * | `removed` | `failed` | lossy: no canonical twin, and `finished` would import a partial payload |
 *
 * Any word this adapter has never seen is `failed`: guessing `downloading`
 * would hide a job that needs a decision.
 */
function mapState(raw: string): ClientState {
  switch (raw) {
    case "active":
      return CLIENT_STATE.downloading;
    case "waiting":
      return CLIENT_STATE.queued;
    case "paused":
      return CLIENT_STATE.paused;
    case "complete":
      return CLIENT_STATE.finished;
    default:
      return CLIENT_STATE.failed;
  }
}

interface Aria2Row {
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
  readonly tags: readonly string[];
  readonly files: readonly ClientFile[];
  /** aria2's own word, kept so a caller can tell `removed` from `error`. */
  readonly rawStatus: string;
  readonly infoHash: string | null;
  readonly uris: readonly string[];
}

interface RpcFault {
  readonly code: number;
  readonly message: string;
}

interface RpcAnswer {
  /** The JSON fault, or null when the call answered. */
  readonly fault: RpcFault | null;
  readonly result: unknown;
}

interface CallOptions {
  /** Names the operation, so a failure never has to print the request. */
  readonly what: string;
  /** A call that changes client state; a timeout may have been applied. */
  readonly mutating?: boolean;
}

function relativeTo(path: string, dir: string | null): string {
  if (dir === null || dir.length === 0) return path;
  const prefix = dir.endsWith("/") ? dir : `${dir}/`;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

function readFiles(value: unknown, dir: string | null): readonly ClientFile[] {
  if (!Array.isArray(value)) return [];
  const files: ClientFile[] = [];
  for (const entry of value) {
    const file = asRecord(entry);
    if (file === null) continue;
    const path = asString(file["path"])?.trim() ?? "";
    if (path.length === 0) continue;
    const sizeBytes = coerceNonNegative(file["length"]) ?? 0;
    const completed = coerceNonNegative(file["completedLength"]) ?? 0;
    files.push({
      name: relativeTo(path, dir),
      sizeBytes,
      // A file with no declared length is reported whole, which is the port's
      // rule for a client without per-file progress.
      progress: sizeBytes > 0 ? clampUnit(completed / sizeBytes) : 1,
    });
  }
  return files;
}

function readUris(files: unknown): readonly string[] {
  if (!Array.isArray(files)) return [];
  const uris: string[] = [];
  for (const entry of files) {
    const file = asRecord(entry);
    const listed = file?.["uris"];
    if (!Array.isArray(listed)) continue;
    for (const value of listed) {
      const uri = asString(asRecord(value)?.["uri"])?.trim() ?? "";
      if (uri.length > 0 && !uris.includes(uri)) uris.push(uri);
    }
  }
  return uris;
}


function readStatus(value: unknown): Aria2Row | null {
  const row = asRecord(value);
  if (row === null) return null;

  const id = asString(row["gid"])?.trim() ?? "";
  // A row with no GID cannot be looked up or removed, so it is not a job this
  // port can represent.
  if (id.length === 0) return null;

  const raw = asString(row["status"])?.trim() ?? "";
  const state = mapState(raw);
  const total = coerceNonNegative(row["totalLength"]);
  const done = coerceNonNegative(row["completedLength"]);
  // A finished download with no declared length is still whole; anything else
  // reports the fraction it has.
  const progress =
    state === CLIENT_STATE.finished
      ? 1
      : total !== null && total > 0 && done !== null
        ? clampUnit(done / total)
        : 0;

  const dir = asString(row["dir"])?.trim() ?? "";
  const files = readFiles(row["files"], dir.length > 0 ? dir : null);
  const torrent = asRecord(row["bittorrent"]);
  const torrentInfo = asRecord(torrent?.["info"]);
  const torrentName = asString(torrentInfo?.["name"])?.trim() ?? "";
  const firstFile = files[0]?.name ?? "";
  const fallbackName = firstFile.split("/").pop() ?? "";
  const name =
    torrentName.length > 0 ? torrentName : fallbackName.length > 0 ? fallbackName : id;

  const uploaded = coerceNonNegative(row["uploadLength"]);
  const rawHash = asString(row["infoHash"])?.trim().toLowerCase() ?? "";
  const error = asString(row["errorMessage"])?.trim() ?? "";

  return {
    id,
    name,
    state,
    detail: joinedDetail(raw, error),
    progress,
    sizeBytes: total,
    bytesLeft: total !== null && done !== null ? Math.max(0, total - done) : null,
    seeds: coerceNonNegative(row["numSeeders"]),
    // aria2 reports every connection, not only the ones sending pieces; there
    // is no separate leecher count to report as peers.
    peers: coerceNonNegative(row["connections"]),
    ratio: total !== null && total > 0 && uploaded !== null ? uploaded / total : null,
    savePath: dir.length > 0 ? dir : null,
    // The content root of a multi-file torrent would be a guess at the layout,
    // so it stays unknown and the importer uses the file manifest instead.
    contentPath: null,
    tags: [],
    files,
    rawStatus: raw,
    infoHash: normaliseTorrentHash(rawHash),
    uris: readUris(row["files"]),
  };
}

const UNAUTHORIZED = /unauthori[sz]ed|authorization/i;

function isNotFound(fault: RpcFault): boolean {
  return fault.code === 3 || /not\s*found|not\s*exist/i.test(fault.message);
}

function faultError(fault: RpcFault, what: string, mutating: boolean): ClientError {
  if (UNAUTHORIZED.test(fault.message)) {
    return new ClientError("auth", `${what}: aria2 refused the RPC secret`);
  }
  // aria2's timeout and network-problem codes answer an `addUri` without
  // saying whether it was accepted, which is the unknown outcome the manager
  // must reconcile rather than resend.
  if (fault.code === 2 || fault.code === 6) {
    return new ClientError("unavailable", `${what}: ${fault.message}`, {
      mayHaveLanded: mutating,
    });
  }
  return new ClientError(
    "rejected",
    `${what}: ${fault.message.length > 0 ? fault.message : `error ${fault.code}`}`,
  );
}

export class Aria2Client implements DownloadClient {
  readonly id: string;
  readonly protocol: DownloadProtocol = DOWNLOAD_PROTOCOL.torrent;

  private readonly baseUrl: string;
  private readonly secret: string | null;
  private readonly savePath: string | null;
  private readonly http: HttpClient;
  private readonly logger: Logger;
  private sequence = 0;

  constructor(options: Aria2Options) {
    const id = options.id?.trim() ?? "";
    this.id = id.length > 0 ? id : "aria2";

    const endpoint = clientEndpoint(options.baseUrl);
    this.baseUrl = endpoint.baseUrl;

    const timeoutMs = clientTimeoutMs(options.timeoutMs, DEFAULT_TIMEOUT_MS);

    const secret = options.secret?.trim() ?? "";
    // Never echo the secret back: it travels in the request body, so it can
    // never reach a URL, a log line or an error message from here.
    this.secret = secret.length > 0 ? secret : null;
    this.savePath = options.savePath ?? null;
    this.logger = options.logger ?? loggerFor("clients.aria2");
    this.http = createHttpClient({
      baseUrl: this.baseUrl,
      timeoutMs,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
  }

  async test(): Promise<void> {
    const answer = await this.ask("aria2.getVersion", [], { what: "reading the version" });
    if (answer.fault !== null) throw faultError(answer.fault, "reading the version", false);
    const body = asRecord(answer.result);
    const version = asString(body?.["version"])?.trim() ?? "";
    // A JSON-RPC endpoint that answers but names no version is not the daemon
    // this adapter knows how to drive.
    if (version.length === 0) {
      throw new ClientError("unsupported", "the RPC endpoint answered without an aria2 version");
    }
    this.logger.debug("probe succeeded", { clientId: this.id, version });
  }

  async list(): Promise<readonly ClientItem[]> {
    const rows = await this.statuses(LIST_KEYS, "listing downloads");
    return rows.map((row) => clientItem(row));
  }

  async get(id: string): Promise<ClientItem | null> {
    const gid = id.trim();
    if (gid.length === 0) return null;
    const row = await this.status(gid);
    return row === null ? null : clientItem(row);
  }

  /**
   * The configured download path, or aria2's own global `dir` option when
   * none is configured.
   */
  async defaultDownloadPath(): Promise<string | null> {
    if (this.savePath !== null) return this.savePath;
    const answer = await this.ask("aria2.getGlobalOption", [], {
      what: "reading the download path",
    });
    if (answer.fault !== null) {
      throw faultError(answer.fault, "reading the download path", false);
    }
    const options = asRecord(answer.result);
    const dir = asString(options?.["dir"])?.trim() ?? "";
    return dir.length > 0 ? dir : null;
  }

  async add(request: AddRequest): Promise<AddResult> {
    const payload = request.payload;
    assertTorrentPayload(payload);

    const link = request.link?.trim() ?? "";
    if (payload === undefined) {
      if (link.length === 0) {
        throw new ClientError("rejected", "a magnet or torrent URL is required");
      }
      let scheme: string;
      try {
        scheme = new URL(link).protocol;
      } catch {
        throw new ClientError("rejected", "the link is not a URL aria2 can fetch");
      }
      if (scheme !== "magnet:" && scheme !== "http:" && scheme !== "https:") {
        // `addUri` also reads a *path on the daemon's host*, which is a different
        // machine; refusing it keeps the adapter's one meaning.
        throw new ClientError(
          "unsupported",
          `aria2 fetches a magnet or an HTTP torrent; ${scheme} is not one`,
        );
      }
    }

    const category = request.category?.trim() ?? "";
    if (category.length > 0) {
      // aria2 has no category field at all. Failing every grab over it would
      // make the adapter unusable in a categorised setup; the client's own
      // silence is logged instead, and the GID is what correlates the job.
      this.logger.warn("aria2 has no category field; the category was not planted", {
        clientId: this.id,
      });
    }
    if ((request.tags ?? []).length > 0) {
      this.logger.debug("aria2 has no tag field; tags were not planted", { clientId: this.id });
    }

    // A snapshot is what makes the add idempotent: aria2 has no duplicate
    // refusal of its own, so a second magnet add would start a second job.
    const hash = payload === undefined ? infoHashFromMagnet(link) : null;
    for (const row of await this.statuses(SCAN_KEYS, "reading the download list")) {
      if (hash !== null && row.infoHash === hash) {
        this.logger.debug("download added", { gid: row.id, duplicate: true });
        return { id: row.id, duplicate: true };
      }
      if (link.length > 0 && row.uris.includes(link)) {
        this.logger.debug("download added", { gid: row.id, duplicate: true });
        return { id: row.id, duplicate: true };
      }
    }

    const options: Record<string, string> = {};
    const savePath = await resolveDownloadDestination({
      ...(request.savePath === undefined ? {} : { requestedSavePath: request.savePath }),
      configuredPath: this.savePath,
      category: category.length > 0 ? category : null,
      defaultPath: () => this.defaultDownloadPath(),
    });
    if (savePath !== null) options["dir"] = savePath;
    if (request.paused === true) options["pause"] = "true";

    const answer =
      payload === undefined
        ? await this.ask("aria2.addUri", [[link], options], {
            what: "adding a download",
            mutating: true,
          })
        : await this.ask(
            "aria2.addTorrent",
            [Buffer.from(payload.bytes).toString("base64"), [], options],
            {
              what: "adding a torrent payload",
              mutating: true,
            },
          );
    if (answer.fault !== null) throw faultError(answer.fault, "adding a download", true);

    const gid = asString(answer.result)?.trim() ?? "";
    if (gid.length === 0) {
      // The job may exist; the adapter just cannot name it. That is an unknown
      // outcome, which the manager must reconcile rather than resend.
      throw new ClientError(
        "unavailable",
        "adding a download: the client accepted the link but did not name the download",
        { mayHaveLanded: true },
      );
    }

    this.logger.debug("download added", { gid, duplicate: false });
    return { id: gid, duplicate: false };
  }

  async remove(id: string, options: RemoveOptions = {}): Promise<void> {
    const gid = id.trim();
    // An absent job is already removed; asking aria2 to remove it would only
    // produce a fault with no more information than the lookup gave us.
    if (gid.length === 0) return;
    const row = await this.status(gid);
    if (row === null) return;

    if (options.deleteFiles === true) {
      // `aria2.remove` stops a download and leaves the data on disk; no RPC
      // deletes it, and pretending otherwise would report a deletion that
      // never happened.
      throw new ClientError(
        "unsupported",
        "aria2 cannot delete downloaded data over RPC; remove the download, then the files separately",
      );
    }

    if (STOPPABLE.has(row.rawStatus)) {
      // A live download is stopped first; one that is already complete, failed
      // or removed has only its result row left to clear.
      const stopped = await this.ask("aria2.remove", [gid], {
        what: `removing ${gid}`,
        mutating: true,
      });
      if (stopped.fault !== null) throw faultError(stopped.fault, `removing ${gid}`, true);
    }

    const cleared = await this.ask("aria2.removeDownloadResult", [gid], {
      what: `removing ${gid}`,
      mutating: true,
    });
    // A result that vanished between the lookup and this call is already
    // removed; only a real refusal is worth raising.
    if (cleared.fault !== null && !isNotFound(cleared.fault)) {
      throw faultError(cleared.fault, `removing ${gid}`, true);
    }
  }

  /** One download by GID; absence is null, an unreadable answer is an outage. */
  private async status(gid: string): Promise<Aria2Row | null> {
    const answer = await this.ask("aria2.tellStatus", [gid, GET_KEYS], {
      what: "reading a download",
    });
    if (answer.fault !== null) {
      if (isNotFound(answer.fault)) return null;
      throw faultError(answer.fault, "reading a download", false);
    }
    const row = readStatus(answer.result);
    if (row === null) {
      throw new ClientError(
        "unavailable",
        "reading a download: the client sent a status that is not a download",
      );
    }
    return row;
  }

  /**
   * The union of active, waiting and stopped, keyed by GID.
   *
   * Later lists win when a download moved between the calls: `tellStopped` is
   * the more advanced of the two snapshots, so a download that finished
   * mid-listing is reported finished rather than twice.
   */
  private async statuses(
    keys: readonly string[],
    what: string,
  ): Promise<readonly Aria2Row[]> {
    const pages = [
      await this.tell("aria2.tellActive", [keys], what),
      await this.tell("aria2.tellWaiting", [0, PAGE_SIZE, keys], what),
      await this.tell("aria2.tellStopped", [0, PAGE_SIZE, keys], what),
    ];

    const byGid = new Map<string, Aria2Row>();
    for (const page of pages) {
      for (const value of page) {
        const row = readStatus(value);
        // One unreadable row is one row; failing the listing over it would
        // turn a single bad download into an outage for every job.
        if (row === null) {
          this.logger.warn("skipping a download row the adapter cannot read", {
            clientId: this.id,
          });
          continue;
        }
        byGid.set(row.id, row);
      }
    }
    return [...byGid.values()];
  }

  private async tell(
    method: string,
    args: readonly unknown[],
    what: string,
  ): Promise<readonly unknown[]> {
    const answer = await this.ask(method, args, { what });
    if (answer.fault !== null) throw faultError(answer.fault, what, false);
    if (!Array.isArray(answer.result)) {
      throw new ClientError("unavailable", `${what}: the client sent a list that is not an array`);
    }
    const result: unknown[] = answer.result;
    return result;
  }

  /** The token is the first parameter of every call when a secret is set. */
  private params(values: readonly unknown[]): readonly unknown[] {
    return this.secret === null ? values : [`token:${this.secret}`, ...values];
  }

  private async ask(
    method: string,
    values: readonly unknown[],
    options: CallOptions,
  ): Promise<RpcAnswer> {
    this.sequence = this.sequence >= MAX_ID ? 1 : this.sequence + 1;
    const mutating = options.mutating === true;
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id: String(this.sequence),
      method,
      params: this.params(values),
    });

    let response: HttpResponse;
    try {
      response = await this.http.request({
        url: `${this.baseUrl}${RPC_PATH}`,
        method: "POST",
        headers: { "content-type": "application/json" },
        body: payload,
        mutating,
        // A read is idempotent and may be retried by the transport; a mutation
        // is not, because a second addUri is a second download if the first won.
        retryable: !mutating,
        // The parsed-body bound, not the payload bound: a JSON or XML-RPC reply
        // parses into an object graph many times its own size. Every download
        // client adapter caps its reply with this same number.
        maxBytes: CONFIG.http.maxJsonBytes.default,
      });
    } catch (error) {
      throw this.translate(error, options.what, mutating);
    }

    const body = asRecord(parseClientJson(response.text(), options.what));
    if (body === null) {
      throw new ClientError(
        "unavailable",
        `${options.what}: the client sent a response that is not an object`,
      );
    }

    const error = asRecord(body["error"]);
    if (error === null) return { fault: null, result: body["result"] };
    const message = asString(error["message"])?.trim() ?? "";
    return {
      fault: {
        code: coerceNumber(error["code"]) ?? 0,
        message: message.length > 0 ? message : "the client refused it without saying why",
      },
      result: null,
    };
  }

  private translate(error: unknown, what: string, mutating: boolean): ClientError {
    return translateHttpError(error, what, mutating, {
      auth: "aria2 refused the RPC secret",
      rateLimited: "aria2",
      unreachable: "aria2",
    });
  }
}
