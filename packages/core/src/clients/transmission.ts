/**
 * Transmission RPC adapter.
 *
 * Three facts shape this file. Transmission has no session endpoint: every
 * call is a JSON-RPC POST to `/transmission/rpc`, and the first call of a
 * session is *refused* with HTTP 409 carrying `X-Transmission-Session-Id`,
 * which must be echoed on exactly one retry — so a session id is a refusal
 * header, not a login. Its credentials are HTTP basic auth, which means the
 * authorization header must never travel to a second host: the shared
 * transport refuses a redirect that leaves the configured origin before a
 * socket opens, and strips the header on a same-origin hop the way it does for
 * every other caller. And it has no error status: status 0 means stopped, so a
 * stopped torrent is `paused` or `finished` depending on `percentDone`, never
 * `failed`, and a status number this adapter has never seen is `failed` rather
 * than a guess at progress.
 *
 * Transmission 4 reports labels; 3.x rejects the field, so the adapter probes
 * `rpc-version` once and asks for `labels` only where the server would answer.
 * Before 4.0 the category and tags cannot be planted, which is logged rather
 * than hidden — they are a marker, not the download.
 *
 * The adapter reports; it never decides. Seeding, deletion and retry policy
 * live above it.
 */

import { CONFIG } from "../config/index.js";
import { DOWNLOAD_PROTOCOL, type DownloadProtocol } from "../domain.js";
import {
  createHttpClient,
  HttpError,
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
  asNumber,
  asString,
  clampUnit,
  nonNegative,
  parseClientJson,
} from "./values.js";
import { V1_INFO_HASH_LENGTHS, normaliseTorrentHash } from "../torrent/hash.js";
import { resolveDownloadDestination } from "../downloads/folders.js";

export interface TransmissionOptions {
  id?: string | undefined;
  /** e.g. `http://127.0.0.1:9091`; a path prefix is allowed for a proxy. */
  baseUrl: string;
  /** HTTP basic auth user; no user means no `authorization` header at all. */
  username?: string | undefined;
  password?: string | undefined;
  /** Applied to `add()` unless the request names its own. */
  downloadDir?: string | undefined;
  timeoutMs?: number | undefined;
  /** A fake in a test; the transport wrapping it is the shared client. */
  fetch?: typeof fetch | undefined;
  /** Injectable so a test can pass `NOOP_LOGGER`; defaults to the process root. */
  logger?: Logger | undefined;
}

/** The shared transport's ceiling; referenced from config, never re-typed. */
export const DEFAULT_TIMEOUT_MS = CONFIG.http.timeoutMs.default;

const RPC_PATH = "/transmission/rpc";

/** rpc-version 17 is Transmission 4.0, the first with `labels`. */
const LABELS_RPC_VERSION = 17;

/**
 * The listing's fields. `labels` is appended only on a server that reports
 * rpc-version 17 or later: an older `torrent-get` refuses the whole request
 * when one field name is unknown, so it cannot be sent speculatively.
 */
const LIST_FIELDS = [
  "hashString",
  "name",
  "status",
  "percentDone",
  "totalSize",
  "leftUntilDone",
  "uploadRatio",
  "peersConnected",
  "peersSendingToUs",
  "downloadDir",
  "errorString",
] as const;

/** Files are the import manifest, so they are asked for only by `get()`. */
const GET_FIELDS = [...LIST_FIELDS, "files"] as const;

/**
 * Transmission's own status words, so `detail` stays the client's vocabulary.
 *
 * | # | Transmission | Ours |
 * | --- | --- | --- |
 * | 0 | stopped | `paused`, or `finished` when `percentDone` is 1 |
 * | 1 | check-wait | `queued` |
 * | 2 | checking | `queued` |
 * | 3 | download-wait | `queued` |
 * | 4 | downloading | `downloading` |
 * | 5 | seed-wait | `finished` — the payload is whole, seeding has not begun |
 * | 6 | seeding | `finished` |
 * | any other | — | `failed` |
 */
const STATUS_WORDS: Readonly<Record<number, string>> = {
  0: "stopped",
  1: "check-wait",
  2: "checking",
  3: "download-wait",
  4: "downloading",
  5: "seed-wait",
  6: "seeding",
};

interface TransmissionTorrent {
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
}

interface RpcOptions {
  /** Names the operation, so a failure never has to print the request. */
  readonly what: string;
  /** A call that changes client state; a timeout may have been applied. */
  readonly mutating?: boolean;
}

function mapState(status: number, progress: number): ClientState {
  if (status === 0) return progress >= 1 ? CLIENT_STATE.finished : CLIENT_STATE.paused;
  if (status === 1 || status === 2 || status === 3) return CLIENT_STATE.queued;
  if (status === 4) return CLIENT_STATE.downloading;
  if (status === 5 || status === 6) return CLIENT_STATE.finished;
  return CLIENT_STATE.failed;
}

function detailFor(status: number, error: string): string | null {
  if (error.length > 0) return error;
  return STATUS_WORDS[status] ?? `status ${status}`;
}

/**
 * The id Transmission accepts: a small integer, a hash, or nothing. `ids` also
 * understands `"recently-active"` and an empty list means every torrent, so a
 * value that is neither a positive integer nor a hash is refused here instead
 * of being sent as something that names more than one job.
 */
function transmissionTarget(id: string): string | number | null {
  const value = id.trim();
  if (/^\d{1,9}$/.test(value)) {
    const numeric = Number(value);
    return numeric > 0 ? numeric : null;
  }
  return normaliseTorrentHash(value, V1_INFO_HASH_LENGTHS);
}

/** What `torrent-add.filename` can be: a magnet, or an HTTP(S) `.torrent`. */
function linkScheme(link: string): string | null {
  try {
    return new URL(link).protocol;
  } catch {
    return null;
  }
}

function readFile(value: unknown): ClientFile | null {
  const file = asRecord(value);
  if (file === null) return null;
  const name = asString(file["name"])?.trim() ?? "";
  if (name.length === 0) return null;
  const sizeBytes = nonNegative(file["length"]) ?? 0;
  const completed = nonNegative(file["bytesCompleted"]) ?? 0;
  return {
    name,
    sizeBytes,
    progress: sizeBytes > 0 ? clampUnit(completed / sizeBytes) : 1,
  };
}

function readFiles(value: unknown): readonly ClientFile[] {
  if (!Array.isArray(value)) return [];
  const files: ClientFile[] = [];
  for (const entry of value) {
    const file = readFile(entry);
    if (file !== null) files.push(file);
  }
  return files;
}

function readTorrent(value: unknown): TransmissionTorrent | null {
  const row = asRecord(value);
  if (row === null) return null;

  // The hash is the id: it survives a Transmission restart, which the integer
  // id does not, and every other endpoint accepts it.
  const id = normaliseTorrentHash(row["hashString"], V1_INFO_HASH_LENGTHS);
  if (id === null) return null;
  const status = asNumber(row["status"]);
  if (status === null) return null;

  const name = asString(row["name"])?.trim() ?? "";
  const progress = clampUnit(asNumber(row["percentDone"]) ?? 0);
  const labels = Array.isArray(row["labels"])
    ? row["labels"]
        .map((label) => asString(label)?.trim() ?? "")
        .filter((label) => label.length > 0)
    : [];

  return {
    id,
    name: name.length > 0 ? name : id,
    state: mapState(status, progress),
    detail: detailFor(status, asString(row["errorString"])?.trim() ?? ""),
    progress,
    sizeBytes: nonNegative(row["totalSize"]),
    bytesLeft: nonNegative(row["leftUntilDone"]),
    // Peers we are downloading from are seeds; the connection count is peers.
    seeds: nonNegative(row["peersSendingToUs"]),
    peers: nonNegative(row["peersConnected"]),
    ratio: nonNegative(row["uploadRatio"]),
    savePath: asString(row["downloadDir"]),
    // Transmission reports no content path; downloadDir + name would be a
    // guess at the layout a multi-file torrent uses, so it stays unknown.
    contentPath: null,
    tags: labels,
    files: readFiles(row["files"]),
  };
}

function labelsOf(request: AddRequest): readonly string[] {
  const labels: string[] = [];
  for (const value of [request.category, ...(request.tags ?? [])]) {
    const label = value?.trim() ?? "";
    if (label.length > 0 && !labels.includes(label)) labels.push(label);
  }
  return labels;
}

export class TransmissionClient implements DownloadClient {
  readonly id: string;
  readonly protocol: DownloadProtocol = DOWNLOAD_PROTOCOL.torrent;

  private readonly baseUrl: string;
  private readonly authorization: string | null;
  private readonly downloadDir: string | null;
  private readonly http: HttpClient;
  private readonly logger: Logger;

  /** Written by the fetch seam, read before the next request. */
  private sessionId: string | null = null;
  /** null until `session-get` has been asked; cached for the process. */
  private labelled: boolean | null = null;

  constructor(options: TransmissionOptions) {
    const id = options.id?.trim() ?? "";
    this.id = id.length > 0 ? id : "transmission";

    const endpoint = clientEndpoint(options.baseUrl);
    this.baseUrl = endpoint.baseUrl;

    const timeoutMs = clientTimeoutMs(options.timeoutMs, DEFAULT_TIMEOUT_MS);

    const username = options.username ?? "";
    // Never echo the credential back: this header is the only place it lives.
    this.authorization =
      username.length === 0
        ? null
        : `Basic ${Buffer.from(`${username}:${options.password ?? ""}`, "utf8").toString("base64")}`;
    this.downloadDir = options.downloadDir ?? null;
    this.logger = options.logger ?? loggerFor("clients.transmission");

    const fetchImpl: typeof fetch =
      options.fetch ?? ((input, init) => globalThis.fetch(input, init));

    // The session id arrives on a 409, and the shared transport raises a
    // non-2xx before an adapter can read a header. Recording it at the fetch
    // seam is what keeps one retry possible without a second transport.
    const capture: typeof fetch = async (input, init) => {
      const response = await fetchImpl(input, init);
      const header = response.headers.get("x-transmission-session-id");
      if (header !== null && header.trim().length > 0) this.sessionId = header.trim();
      return response;
    };

    this.http = createHttpClient({
      baseUrl: this.baseUrl,
      timeoutMs,
      fetch: capture,
    });
  }

  async test(): Promise<void> {
    const session = await this.rpc("session-get", {}, { what: "reading the session" });
    this.logger.debug("probe succeeded", {
      clientId: this.id,
      rpcVersion: asNumber(session["rpc-version"]) ?? "unknown",
    });
  }

  async list(): Promise<readonly ClientItem[]> {
    const rows = await this.torrents(await this.fields(LIST_FIELDS));
    return rows.map((row) => clientItem(row));
  }

  /**
   * The configured download directory, or Transmission's own `download-dir`
   * from the session when none is configured.
   */
  async defaultDownloadPath(): Promise<string | null> {
    if (this.downloadDir !== null) return this.downloadDir;
    const session = await this.rpc("session-get", {}, { what: "reading the download path" });
    const path = asString(session["download-dir"])?.trim() ?? "";
    return path.length > 0 ? path : null;
  }

  async get(id: string): Promise<ClientItem | null> {
    const target = transmissionTarget(id);
    if (target === null) return null;
    const rows = await this.torrents(await this.fields(GET_FIELDS), [target]);
    const row = rows[0];
    return row === undefined ? null : clientItem(row);
  }

  async add(request: AddRequest): Promise<AddResult> {
    const payload = request.payload;
    assertTorrentPayload(payload);

    const link = request.link?.trim() ?? "";
    if (payload === undefined) {
      if (link.length === 0) {
        throw new ClientError("rejected", "a magnet or torrent URL is required");
      }
      const scheme = linkScheme(link);
      if (scheme !== "magnet:" && scheme !== "http:" && scheme !== "https:") {
        // Transmission fetches an HTTP URL or parses a magnet itself; a `file:`
        // path names a file on the RPC server, which is not the same machine.
        throw new ClientError(
          "unsupported",
          `Transmission fetches a magnet or an HTTP torrent; ${scheme ?? "that link"} is not one`,
        );
      }
    }

    const args: Record<string, unknown> =
      payload === undefined
        ? { filename: link }
        : { metainfo: Buffer.from(payload.bytes).toString("base64") };
    const savePath = await resolveDownloadDestination({
      ...(request.savePath === undefined ? {} : { requestedSavePath: request.savePath }),
      configuredPath: this.downloadDir,
      category: request.category,
      defaultPath: () => this.defaultDownloadPath(),
    });
    if (savePath !== null) args["download-dir"] = savePath;
    if (request.paused === true) args["paused"] = true;

    const labels = labelsOf(request);
    if (labels.length > 0) {
      if (await this.labelsSupported()) {
        args["labels"] = labels;
      } else {
        this.logger.warn(
          "Transmission before 4.0 has no labels; the category and tags were not planted",
          { clientId: this.id },
        );
      }
    }

    const body = await this.rpc("torrent-add", args, {
      what: "adding a torrent",
      mutating: true,
    });

    // The client names the torrent in both cases; `torrent-duplicate` is how
    // Transmission itself guarantees one job per torrent.
    for (const key of ["torrent-added", "torrent-duplicate"] as const) {
      const entry = asRecord(body[key]);
      const hash = normaliseTorrentHash(entry?.["hashString"], V1_INFO_HASH_LENGTHS);
      if (entry !== null && hash !== null) {
        this.logger.debug("torrent added", { hash, duplicate: key === "torrent-duplicate" });
        return { id: hash, duplicate: key === "torrent-duplicate" };
      }
    }

    // The job may exist; the adapter just cannot name it. That is an unknown
    // outcome, which the manager must reconcile rather than resend.
    throw new ClientError(
      "unavailable",
      "adding a torrent: the client accepted the link but did not name the torrent",
      { mayHaveLanded: true },
    );
  }

  async remove(id: string, options: RemoveOptions = {}): Promise<void> {
    const target = transmissionTarget(id);
    // An id that cannot name one torrent is never sent: `ids: []` means every
    // torrent, and the hash form is the only one worth forwarding.
    if (target === null) return;
    await this.rpc(
      "torrent-remove",
      { ids: [target], "delete-local-data": options.deleteFiles === true },
      { what: `removing ${String(target)}`, mutating: true },
    );
  }

  /**
   * Transmission 4 labels are a single list, so removing one means writing
   * back the labels that remain. Older servers had no labels to plant.
   */
  async removeTags(id: string, tags: readonly string[]): Promise<void> {
    const removed = new Set(tags.map((tag) => tag.trim()).filter((tag) => tag.length > 0));
    const target = transmissionTarget(id);
    if (removed.size === 0 || target === null) return;
    if (!(await this.labelsSupported())) return;
    const rows = await this.torrents(await this.fields(["hashString", "status"]), [target]);
    const row = rows[0];
    if (row === undefined) return;
    const labels = row.tags.filter((label) => !removed.has(label));
    if (labels.length === row.tags.length) return;
    await this.rpc(
      "torrent-set",
      { ids: [target], labels },
      { what: `removing tags from ${String(target)}`, mutating: true },
    );
  }

  /** Hides the `labels` field from a server that would refuse it. */
  private async fields(base: readonly string[]): Promise<readonly string[]> {
    return (await this.labelsSupported()) ? [...base, "labels"] : base;
  }

  private async labelsSupported(): Promise<boolean> {
    if (this.labelled !== null) return this.labelled;
    const session = await this.rpc("session-get", {}, { what: "reading the session" });
    this.labelled = (asNumber(session["rpc-version"]) ?? 0) >= LABELS_RPC_VERSION;
    return this.labelled;
  }

  private async torrents(
    fields: readonly string[],
    ids?: readonly (string | number)[],
  ): Promise<readonly TransmissionTorrent[]> {
    const args: Record<string, unknown> = { fields };
    if (ids !== undefined) args["ids"] = ids;
    const body = await this.rpc("torrent-get", args, { what: "listing torrents" });
    const rows = body["torrents"];
    if (!Array.isArray(rows)) {
      throw new ClientError("unavailable", "the client sent a torrent list that is not an array");
    }

    const torrents: TransmissionTorrent[] = [];
    for (const value of rows) {
      const torrent = readTorrent(value);
      // One unreadable row is one row; failing the listing over it would turn
      // a single bad torrent into an outage for every job on the client.
      if (torrent === null) {
        this.logger.warn("skipping a torrent row the adapter cannot read", { clientId: this.id });
        continue;
      }
      torrents.push(torrent);
    }
    return torrents;
  }

  private async rpc(
    method: string,
    args: Readonly<Record<string, unknown>>,
    options: RpcOptions,
  ): Promise<Record<string, unknown>> {
    const payload = JSON.stringify({ method, arguments: args });
    const mutating = options.mutating === true;

    let response: HttpResponse;
    try {
      response = await this.post(payload, mutating);
    } catch (error) {
      if (!HttpError.is(error) || error.status !== 409) {
        throw this.translate(error, options.what, mutating);
      }
      if (this.sessionId === null) {
        throw new ClientError(
          "unavailable",
          `${options.what}: the client refused the session and named no replacement`,
        );
      }
      // Exactly one retry, with the id the refusal handed over. A second 409
      // means the session is still not accepted and the caller must see it.
      this.logger.debug("retrying with a new session id", { clientId: this.id });
      try {
        response = await this.post(payload, mutating);
      } catch (retryError) {
        throw this.translate(retryError, options.what, mutating);
      }
    }

    const body = asRecord(parseClientJson(response.text(), options.what));
    if (body === null) {
      throw new ClientError(
        "unavailable",
        `${options.what}: the client sent a response that is not an object`,
      );
    }
    const result = asString(body["result"]) ?? "";
    if (result !== "success") {
      throw new ClientError(
        "rejected",
        `${options.what}: Transmission answered ${result.length > 0 ? result : "without a result"}`,
      );
    }
    return asRecord(body["arguments"]) ?? {};
  }

  private post(payload: string, mutating: boolean): Promise<HttpResponse> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.sessionId !== null) headers["x-transmission-session-id"] = this.sessionId;
    if (this.authorization !== null) headers["authorization"] = this.authorization;

    return this.http.request({
      url: `${this.baseUrl}${RPC_PATH}`,
      method: "POST",
      headers,
      body: payload,
      mutating,
      // A read is idempotent and may be retried by the transport; a mutation
      // is not, because a second add is a second torrent if the first landed.
      retryable: !mutating,
      maxBytes: CONFIG.http.maxJsonBytes.default,
    });
  }

  private translate(error: unknown, what: string, mutating: boolean): ClientError {
    return translateHttpError(error, what, mutating, {
      auth: "Transmission refused the credentials",
      rateLimited: "Transmission",
      unreachable: "Transmission",
    });
  }
}
