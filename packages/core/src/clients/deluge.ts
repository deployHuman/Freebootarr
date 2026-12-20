/**
 * Deluge JSON-RPC adapter.
 *
 * Three facts shape this file. Deluge has a real session — `auth.login` sets a
 * cookie — but it forgets the session when the daemon restarts, and it reports
 * that as an ordinary fault (`Not authenticated`) inside a 200, not as HTTP
 * 401. So the adapter signs in once, and re-signs exactly once when a fault
 * says the session is gone; anything after that is the caller's problem, never
 * a login loop. Its words are its own (`Queued`, `Down`, `Up`, `Seeding`,
 * `Paused`, `Error`, `Checking`, plus `Allocating` and `Moving`) and progress
 * arrives as a percentage, so both are translated here and nowhere else. And
 * its torrent id is the info hash the plugin returns from an add, which is why
 * `add()` can answer with an id even when the listing has not caught up yet.
 *
 * `Moving` is `downloading`, not `finished`: the payload is whole but it is
 * being relocated, and handing the importer files that are still moving is the
 * failure the SABnzbd adapter avoids for unpacking on the same grounds.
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
  asNumber,
  asString,
  clampUnit,
  nonNegative,
  parseClientJson,
  joinedDetail,
} from "./values.js";
import { V1_INFO_HASH_LENGTHS, normaliseTorrentHash } from "../torrent/hash.js";
import { resolveDownloadDestination } from "../downloads/folders.js";

export interface DelugeOptions {
  id?: string | undefined;
  /** e.g. `http://127.0.0.1:8112`; a path prefix is allowed for a proxy. */
  baseUrl: string;
  /** Deluge's web-password; there is no user name in the RPC login. */
  password: string;
  /** Applied to `add()` unless the request names its own; the Label plugin's label. */
  category?: string | undefined;
  savePath?: string | undefined;
  timeoutMs?: number | undefined;
  fetch?: typeof fetch | undefined;
  /** Injectable so a test can pass `NOOP_LOGGER`; defaults to the process root. */
  logger?: Logger | undefined;
}

/** The shared transport's ceiling; referenced from config, never re-typed. */
export const DEFAULT_TIMEOUT_MS = CONFIG.http.timeoutMs.default;

const RPC_PATH = "/json";

/** The words Deluge uses for a torrent, as it reports them. */
const QUEUED_STATES: ReadonlySet<string> = new Set(["Queued", "Allocating", "Checking"]);
const DOWNLOADING_STATES: ReadonlySet<string> = new Set(["Down", "Downloading"]);
const SEEDING_STATES: ReadonlySet<string> = new Set(["Up", "Seeding"]);
const PAUSED_STATES: ReadonlySet<string> = new Set(["Paused"]);
const FAILED_STATES: ReadonlySet<string> = new Set(["Error"]);
/** Whole, but still being moved: not importable yet. */
const MOVING_STATES: ReadonlySet<string> = new Set(["Moving"]);

const LIST_FIELDS = [
  "name",
  "state",
  "progress",
  "total_size",
  "total_done",
  "num_seeds",
  "num_peers",
  "ratio",
  "save_path",
  "label",
  "message",
] as const;

/** Files are the import manifest, so `get()` pays for them and `list()` does not. */
const GET_FIELDS = [...LIST_FIELDS, "files", "file_progress"] as const;

const MAX_ID = 2 ** 31 - 1;

interface DelugeTorrent {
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
  /** The Label plugin's label; one per torrent, and the category it is filed under. */
  readonly category: string | null;
  readonly tags: readonly string[];
  readonly files: readonly ClientFile[];
}

interface CallOptions {
  /** Names the operation, so a failure never has to print the request. */
  readonly what: string;
  /** A call that changes client state; a timeout may have been applied. */
  readonly mutating?: boolean;
}

interface Decoded {
  /** The fault message, or null when the call answered. */
  readonly fault: string | null;
  readonly result: unknown;
  readonly headers: Headers;
}

function mapState(raw: string): ClientState {
  if (SEEDING_STATES.has(raw)) return CLIENT_STATE.finished;
  if (FAILED_STATES.has(raw)) return CLIENT_STATE.failed;
  if (PAUSED_STATES.has(raw)) return CLIENT_STATE.paused;
  if (QUEUED_STATES.has(raw)) return CLIENT_STATE.queued;
  if (DOWNLOADING_STATES.has(raw) || MOVING_STATES.has(raw)) return CLIENT_STATE.downloading;
  // A word this adapter has never seen is a job that needs a decision, not a
  // guess at progress.
  return CLIENT_STATE.failed;
}


/** `Not authenticated` is Deluge's whole vocabulary for "sign in again". */
function isUnauthenticated(message: string): boolean {
  return /not\s*authenticated/i.test(message);
}

function cookieOf(headers: Headers): string | null {
  const getSetCookie = (headers as { getSetCookie?: () => string[] }).getSetCookie;
  const raw =
    typeof getSetCookie === "function" ? getSetCookie.call(headers) : headers.get("set-cookie");
  const header = Array.isArray(raw) ? raw[0] : raw;
  const pair = header?.split(";", 1)[0]?.trim() ?? "";
  return pair.includes("=") ? pair : null;
}

function readFiles(files: unknown, progress: unknown): readonly ClientFile[] {
  if (!Array.isArray(files)) return [];
  const fractions = Array.isArray(progress) ? progress : [];
  const result: ClientFile[] = [];
  files.forEach((value, index) => {
    const file = asRecord(value);
    if (file === null) return;
    const name = asString(file["path"])?.trim() ?? "";
    if (name.length === 0) return;
    const sizeBytes = nonNegative(file["size"]) ?? 0;
    // `file_progress` is parallel to `files`; a client that omits it reports a
    // whole file, which is the port's rule for a client without per-file data.
    const fraction = clampUnit(asNumber(fractions[index]) ?? 1);
    result.push({ name, sizeBytes, progress: fraction });
  });
  return result;
}

function readTorrent(hash: unknown, value: unknown): DelugeTorrent | null {
  const id = normaliseTorrentHash(hash, V1_INFO_HASH_LENGTHS);
  if (id === null) return null;
  const row = asRecord(value);
  if (row === null) return null;

  const raw = asString(row["state"])?.trim() ?? "";
  const name = asString(row["name"])?.trim() ?? "";
  const percent = asNumber(row["progress"]);
  const total = nonNegative(row["total_size"]);
  const done = nonNegative(row["total_done"]);
  const progress =
    percent !== null
      ? clampUnit(percent / 100)
      : total !== null && total > 0 && done !== null
        ? clampUnit(done / total)
        : 0;
  const label = asString(row["label"])?.trim() ?? "";

  return {
    id,
    name: name.length > 0 ? name : id,
    state: mapState(raw),
    detail: joinedDetail(raw, asString(row["message"])?.trim() ?? ""),
    progress,
    sizeBytes: total,
    bytesLeft: total !== null && done !== null ? Math.max(0, total - done) : null,
    seeds: nonNegative(row["num_seeds"]),
    peers: nonNegative(row["num_peers"]),
    ratio: nonNegative(row["ratio"]),
    savePath: asString(row["save_path"]),
    // Deluge reports no content path; save_path + name would be a guess at the
    // layout a multi-file torrent uses, so it stays unknown.
    contentPath: null,
    category: label.length > 0 ? label : null,
    tags: label.length > 0 ? [label] : [],
    files: readFiles(row["files"], row["file_progress"]),
  };
}

export class DelugeClient implements DownloadClient {
  readonly id: string;
  readonly protocol: DownloadProtocol = DOWNLOAD_PROTOCOL.torrent;

  private readonly baseUrl: string;
  private readonly password: string;
  private readonly category: string | null;
  private readonly savePath: string | null;
  private readonly http: HttpClient;
  private readonly logger: Logger;

  private cookie: string | null = null;
  private loginInFlight: Promise<void> | null = null;
  private sequence = 0;

  constructor(options: DelugeOptions) {
    const id = options.id?.trim() ?? "";
    this.id = id.length > 0 ? id : "deluge";

    const endpoint = clientEndpoint(options.baseUrl);
    this.baseUrl = endpoint.baseUrl;

    const timeoutMs = clientTimeoutMs(options.timeoutMs);

    // The password never appears in a URL, so it cannot reach a log through
    // the transport's message; it is still never echoed in our own.
    this.password = options.password;
    this.category = options.category ?? null;
    this.savePath = options.savePath ?? null;
    this.logger = options.logger ?? loggerFor("clients.deluge");
    this.http = createHttpClient({
      baseUrl: this.baseUrl,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
  }

  async test(): Promise<void> {
    await this.ensureLogin();
    // A keyed read is what proves the session, not the login alone: Deluge
    // answers `auth.login` before the session cookie is usable.
    const jobs = await this.sessionState();
    this.logger.debug("probe succeeded", { clientId: this.id, jobs: jobs.size });
  }

  async list(): Promise<readonly ClientItem[]> {
    const statuses = asRecord(
      await this.call("core.get_torrents_status", [{}, LIST_FIELDS], {
        what: "listing torrents",
      }),
    );
    if (statuses === null) {
      throw new ClientError("unavailable", "the client sent a torrent list that is not an object");
    }

    const torrents: ClientItem[] = [];
    for (const [hash, value] of Object.entries(statuses)) {
      const torrent = readTorrent(hash, value);
      // One unreadable row is one row; failing the listing over it would turn
      // a single bad torrent into an outage for every job on the client.
      if (torrent === null) {
        this.logger.warn("skipping a torrent row the adapter cannot read", { clientId: this.id });
        continue;
      }
      torrents.push(clientItem(torrent));
    }
    return torrents;
  }

  async get(id: string): Promise<ClientItem | null> {
    const target = normaliseTorrentHash(id, V1_INFO_HASH_LENGTHS);
    if (target === null) return null;
    const torrent = await this.status(target, GET_FIELDS);
    return torrent === null ? null : clientItem(torrent);
  }

  /**
   * The configured download path, or Deluge's own `download_location` when
   * none is configured. A missing field is absence, not zero.
   */
  async defaultDownloadPath(): Promise<string | null> {
    if (this.savePath !== null) return this.savePath;
    const config = asRecord(
      await this.call("core.get_config", [], { what: "reading the download path" }),
    );
    const path = asString(config?.["download_location"])?.trim() ?? "";
    return path.length > 0 ? path : null;
  }

  async add(request: AddRequest): Promise<AddResult> {
    const payload = request.payload;
    assertTorrentPayload(payload);

    const link = request.link?.trim() ?? "";
    let scheme = "";
    if (payload === undefined) {
      if (link.length === 0) {
        throw new ClientError("rejected", "a magnet or torrent URL is required");
      }
      try {
        scheme = new URL(link).protocol;
      } catch {
        throw new ClientError("rejected", "the link is not a URL Deluge can fetch");
      }
    }

    const options: Record<string, unknown> = {};
    const category = request.category ?? this.category;
    const savePath = await resolveDownloadDestination({
      ...(request.savePath === undefined ? {} : { requestedSavePath: request.savePath }),
      configuredPath: this.savePath,
      category,
      defaultPath: () => this.defaultDownloadPath(),
    });
    if (savePath !== null) options["download_location"] = savePath;
    if (request.paused === true) options["add_paused"] = true;
    // Deluge's Label plugin reads `label` from the add options; without the
    // plugin the key is ignored, which the listing makes visible as no label.
    if (category !== null) options["label"] = category;
    if ((request.tags ?? []).length > 0) {
      // One Label plugin label per torrent: the marker cannot be planted here,
      // and pretending it was would make a later search for it a false negative.
      this.logger.debug("Deluge holds one label per torrent; tags were not planted", {
        clientId: this.id,
      });
    }

    // The listing before the add is what turns the client's answer into
    // "duplicate": Deluge returns the same hash for a torrent it already holds
    // and never says which case it was.
    const before = await this.sessionState();

    let method: string;
    let params: readonly unknown[];
    if (payload !== undefined) {
      method = "core.add_torrent_file";
      params = [
        payload.filename.trim() || "download.torrent",
        Buffer.from(payload.bytes).toString("base64"),
        options,
      ];
    } else if (scheme === "magnet:") {
      method = "core.add_torrent_magnet";
      params = [link, options];
    } else if (scheme === "http:" || scheme === "https:") {
      method = "core.add_torrent_url";
      params = [link, options];
    } else {
      // Deluge fetches an HTTP URL or parses a magnet itself; a `file:` path
      // names a file on the daemon's host, which is not the same machine.
      throw new ClientError(
        "unsupported",
        `Deluge fetches a magnet or an HTTP torrent; ${scheme} is not one`,
      );
    }

    const result = await this.call(method, params, {
      what: "adding a torrent",
      mutating: true,
    });
    const hash = normaliseTorrentHash(result, V1_INFO_HASH_LENGTHS);
    if (hash === null) {
      // The job may exist; the adapter just cannot name it. That is an unknown
      // outcome, which the manager must reconcile rather than resend.
      throw new ClientError(
        "unavailable",
        "adding a torrent: the client accepted the link but did not name the torrent",
        { mayHaveLanded: true },
      );
    }

    const duplicate = before.has(hash);
    this.logger.debug("torrent added", { hash, duplicate });
    return { id: hash, duplicate };
  }

  async remove(id: string, options: RemoveOptions = {}): Promise<void> {
    const target = normaliseTorrentHash(id, V1_INFO_HASH_LENGTHS);
    if (target === null) return;
    // Deluge faults for a hash it no longer holds, so the absence is settled
    // before the removal instead of being read out of an error string.
    if ((await this.status(target, LIST_FIELDS)) === null) return;

    const removed = await this.call("core.remove_torrent", [target, options.deleteFiles === true], {
      what: `removing ${target}`,
      mutating: true,
    });
    if (removed !== true) {
      this.logger.warn("the client did not confirm the removal", { clientId: this.id, target });
    }
  }

  private async status(
    hash: string,
    fields: readonly string[],
  ): Promise<DelugeTorrent | null> {
    const statuses = asRecord(
      await this.call("core.get_torrents_status", [{ id: [hash] }, fields], {
        what: "reading a torrent",
      }),
    );
    return readTorrent(hash, statuses?.[hash]);
  }

  private async sessionState(): Promise<ReadonlySet<string>> {
    const ids = await this.call("core.get_session_state", [], { what: "reading the session" });
    if (!Array.isArray(ids)) {
      throw new ClientError("unavailable", "the client sent a session state that is not a list");
    }
    const hashes = new Set<string>();
    for (const value of ids) {
      const hash = asString(value)?.trim().toLowerCase() ?? "";
      if (hash.length > 0) hashes.add(hash);
    }
    return hashes;
  }

  private async call(
    method: string,
    params: readonly unknown[],
    options: CallOptions,
  ): Promise<unknown> {
    await this.ensureLogin();
    const mutating = options.mutating === true;

    let decoded = await this.post(method, params, mutating, options.what);
    if (decoded.fault !== null && isUnauthenticated(decoded.fault)) {
      // The daemon restarted or dropped the session. One fresh login, one
      // retry; a second refusal is the caller's to see.
      this.logger.warn("re-login after an expired session", { clientId: this.id });
      this.cookie = null;
      await this.ensureLogin();
      decoded = await this.post(method, params, mutating, options.what);
    }

    if (decoded.fault !== null) {
      if (isUnauthenticated(decoded.fault)) {
        throw new ClientError("auth", `${options.what}: Deluge refused the session`);
      }
      throw new ClientError("rejected", `${options.what}: ${decoded.fault}`);
    }
    return decoded.result;
  }

  private async ensureLogin(): Promise<void> {
    if (this.cookie !== null) return;
    const inFlight = this.loginInFlight;
    if (inFlight !== null) {
      await inFlight;
      return;
    }
    const attempt = this.login();
    this.loginInFlight = attempt;
    try {
      await attempt;
    } finally {
      this.loginInFlight = null;
    }
  }

  private async login(): Promise<void> {
    let response: HttpResponse;
    try {
      response = await this.request("auth.login", [this.password], false);
    } catch (error) {
      throw this.translate(error, "signing in", false);
    }
    const decoded = this.decode(response, "signing in");
    if (decoded.fault !== null) {
      throw new ClientError("auth", "Deluge refused the sign-in; check the password");
    }
    if (decoded.result !== true) {
      throw new ClientError("auth", "Deluge refused the sign-in; check the password");
    }

    const cookie = cookieOf(response.headers);
    // A Deluge that answers true without a cookie cannot be called again, so
    // this is a refusal, not a partially successful sign-in.
    if (cookie === null) {
      throw new ClientError("auth", "Deluge accepted the password but set no session cookie");
    }
    this.cookie = cookie;
    this.logger.debug("login succeeded", { clientId: this.id });
  }

  private async post(
    method: string,
    params: readonly unknown[],
    mutating: boolean,
    what: string,
  ): Promise<Decoded> {
    let response: HttpResponse;
    try {
      response = await this.request(method, params, mutating);
    } catch (error) {
      throw this.translate(error, what, mutating);
    }
    return this.decode(response, what);
  }

  private request(
    method: string,
    params: readonly unknown[],
    mutating: boolean,
  ): Promise<HttpResponse> {
    this.sequence = this.sequence >= MAX_ID ? 1 : this.sequence + 1;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.cookie !== null) headers["cookie"] = this.cookie;

    return this.http.request({
      url: `${this.baseUrl}${RPC_PATH}`,
      method: "POST",
      headers,
      body: JSON.stringify({ method, params, id: this.sequence }),
      mutating,
      // A read is idempotent and may be retried by the transport; a mutation
      // is not, because a second add is a second torrent if the first landed.
      retryable: !mutating,
      maxBytes: CONFIG.http.maxJsonBytes.default,
    });
  }

  private decode(response: HttpResponse, what: string): Decoded {
    const body = asRecord(parseClientJson(response.text(), what));
    if (body === null) {
      throw new ClientError(
        "unavailable",
        `${what}: the client sent a response that is not an object`,
      );
    }
    const error = asRecord(body["error"]);
    if (error === null) {
      return { fault: null, result: body["result"], headers: response.headers };
    }
    const message = asString(error["message"])?.trim() ?? "";
    return {
      fault: message.length > 0 ? message : "the client refused it without saying why",
      result: null,
      headers: response.headers,
    };
  }

  private translate(error: unknown, what: string, mutating: boolean): ClientError {
    return translateHttpError(error, what, mutating, {
      auth: "Deluge refused the credentials",
      rateLimited: "Deluge",
      unreachable: "Deluge",
    });
  }
}
