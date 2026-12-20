/**
 * qBittorrent WebUI API v2 adapter.
 *
 * Three facts shape this file. qBittorrent has no job id apart from the
 * torrent itself, so the info hash *is* the id and a hybrid torrent has two
 * hashes that must both resolve. Its only session state is a cookie, and a
 * 403 means "this cookie is no longer accepted" — answered with exactly one
 * fresh login and one retry, never a loop. And a magnet carries an identity
 * before it is sent while an HTTP `.torrent` link does not, so a second add
 * can be refused only where the protocol supplies something to compare.
 *
 * The adapter reports; it never decides. Seeding, deletion and retry policy
 * live above it, so an unknown state becomes `failed` with the client's own
 * word in `detail` rather than a guess at progress.
 */

import { randomUUID } from "node:crypto";

import type { DownloadProtocol } from "../domain.js";
import type { Logger } from "../logs/logger.js";
import { CONFIG } from "../config/index.js";
import {
  createHttpClient,
  HttpError,
  type HttpClient,
  type HttpResponse,
} from "../http/index.js";
import { loggerFor } from "../logs/root.js";
import {
  ClientError,
  clientItem,
  type AddRequest,
  type AddResult,
  type ClientErrorKind,
  type ClientErrorOptions,
  type ClientFile,
  type ClientFolder,
  type ClientFolderPort,
  type ClientItem,
  type ClientState,
  type DownloadClient,
  type RemoveOptions,
} from "./types.js";
import {
  assertTorrentPayload,
  clientEndpoint,
  clientTimeoutMs,
} from "./transport.js";
import { asRecord } from "../json.js";
import {
  asNumber,
  asString,
  clampUnit,
  nonNegative,
  parseClientJson,
} from "./values.js";
import { folderNameForCategory, joinDownloadPath } from "../downloads/folders.js";
import { infoHashFromMagnet, normaliseTorrentHash } from "../torrent/hash.js";
import { messageOf } from "../errors.js";

export interface QbittorrentOptions {
  id?: string | undefined;
  /** e.g. `http://127.0.0.1:8080`; a path prefix is allowed for a proxy. */
  baseUrl: string;
  username?: string | undefined;
  password?: string | undefined;
  /** Applied to `add()` unless the request names its own. */
  category?: string | undefined;
  savePath?: string | undefined;
  timeoutMs?: number | undefined;
  fetch?: typeof fetch | undefined;
  /** Injectable so a test can pass `NOOP_LOGGER`; defaults to the process root. */
  logger?: Logger | undefined;
}

/**
 * qBittorrent's own wait follows the shared ceiling rather than a local copy: a
 * client adapter that times out sooner than every other request is a second
 * policy, and the day the two disagree the shorter one looks like a broken
 * client. Exported so a test can name it instead of retyping the number.
 */
export const DEFAULT_TIMEOUT_MS = CONFIG.http.timeoutMs.default;

/** The wait between looks for a torrent the client has just accepted. */
const ADD_LOOKUP_DELAYS_MS = [0, 100, 300] as const;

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

/**
 * qBittorrent v5 renamed paused to stopped; both spellings stay here because a
 * fleet is never upgraded at once.
 */
function mapState(raw: string, progress: number): ClientState {
  if (progress >= 1 && COMPLETE_UPLOAD_STATES.has(raw)) return "finished";
  if (QUEUED_STATES.has(raw)) return "queued";
  if (TRANSFERRING_STATES.has(raw)) return "downloading";
  if (STOPPED_STATES.has(raw)) return "paused";
  // `error`, `missingFiles` and any word this adapter has never seen are all
  // failures: guessing "downloading" would hide a job that needs a decision.
  return "failed";
}

interface TorrentRow {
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

interface TorrentEntry {
  readonly row: TorrentRow;
  readonly item: ClientItem;
}

interface RequestSpec {
  readonly method: "GET" | "POST";
  readonly body?: string | Uint8Array;
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * True for a request that changes state. A timeout on one of those may have
   * been applied, so the error must say so rather than look like a refusal the
   * manager may fail over.
   */
  readonly mutating?: boolean;
}

/**
 * A multipart form with text fields and one file. qBittorrent accepts a
 * `.torrent` on `torrents/add`; the boundary is random so a filename can never
 * collide with it.
 */
function multipartForm(
  fields: Readonly<Record<string, string>>,
  file: {
    readonly field: string;
    readonly filename: string;
    readonly contentType: string;
    readonly bytes: Uint8Array;
  },
): { body: Uint8Array; headers: Record<string, string> } {
  const boundary = `----freebootarr-${randomUUID()}`;
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(
      encoder.encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      ),
    );
  }
  const safeName = file.filename.replace(/["\r\n]/g, "_");
  chunks.push(
    encoder.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${safeName}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
    ),
  );
  chunks.push(file.bytes);
  chunks.push(encoder.encode(`\r\n--${boundary}--\r\n`));

  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {
    body,
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

const CONFIGURATION_READS = {
  version: ["/api/v2/app/version", "reading the application version"],
  apiVersion: ["/api/v2/app/webapiVersion", "reading the Web API version"],
  preferences: ["/api/v2/app/preferences", "reading the preferences"],
  categories: ["/api/v2/torrents/categories", "reading the categories"],
} as const;

function readTorrent(value: unknown): TorrentRow | null {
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

function setCookieHeaders(headers: Headers): readonly string[] {
  const getSetCookie = (headers as { getSetCookie?: () => string[] }).getSetCookie;
  if (typeof getSetCookie === "function") return getSetCookie.call(headers);
  const raw = headers.get("set-cookie");
  return raw === null ? [] : raw.split(/,(?=[^;]+=)/);
}

/**
 * v5 sets `QBT_SID_<port>` when configured, so the name the server chose is
 * reused instead of assuming `SID`.
 */
function sessionCookie(headers: Headers): string | null {
  for (const header of setCookieHeaders(headers)) {
    const pair = header.split(";", 1)[0]?.trim() ?? "";
    const separator = pair.indexOf("=");
    if (separator <= 0) continue;
    const name = pair.slice(0, separator).trim();
    const value = pair.slice(separator + 1).trim();
    if (name.length > 0 && value.length > 0) return `${name}=${value}`;
  }
  return null;
}

function retryAfterMs(value: string | null): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const at = Date.parse(trimmed);
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now());
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * A refusal whose status the caller may still act on: a stale cookie is a 403,
 * an absent file list is a 404 and a refused link is a 409 or 415. It is still
 * a `ClientError`, so no caller outside this module sees a new error type.
 */
class RefusedAnswer extends ClientError {
  readonly status: number;

  constructor(
    status: number,
    kind: ClientErrorKind,
    message: string,
    options: ClientErrorOptions = {},
  ) {
    super(kind, message, options);
    this.status = status;
  }
}

/** Configuration callers distinguish a wrong WebUI address from an outage. */
function configurationFailure(error: unknown, what: string): unknown {
  if (!(error instanceof RefusedAnswer)) return error;
  const { status } = error;
  if (status >= 300 && status < 400) {
    return new ClientError("rejected", `${what} was redirected; check the WebUI base URL`);
  }
  if (status === 404) {
    return new ClientError("rejected", `${what}: the client answered HTTP 404; check the base URL`);
  }
  if (status < 500 && status !== 408 && error.kind === "unavailable") {
    return new ClientError("rejected", error.message);
  }
  return error;
}

export class QbittorrentClient implements DownloadClient {
  readonly id: string;
  readonly protocol: DownloadProtocol = "torrent";

  private readonly baseUrl: string;
  private readonly origin: string;
  private readonly username: string;
  private readonly password: string;
  private readonly category: string | null;
  private readonly savePath: string | null;
  private readonly http: HttpClient;
  private readonly logger: Logger;

  /**
   * Folder-backed categories, when the client supports them. Exposed as a
   * port so planning and provisioning never special-case the adapter.
   */
  readonly folderPort: ClientFolderPort;

  private cookie: string | null = null;
  private loginInFlight: Promise<void> | null = null;
  /** The client's category names and their save paths, read once. */
  private categories: Map<string, string> | null = null;
  /** The client's own save_path preference, read once when needed. */
  private clientDefaultPath: string | null | undefined;

  constructor(options: QbittorrentOptions) {
    const id = options.id?.trim() ?? "";
    this.id = id.length > 0 ? id : "qbittorrent";

    const endpoint = clientEndpoint(options.baseUrl);
    this.baseUrl = endpoint.baseUrl;
    this.origin = endpoint.origin;

    const timeoutMs = clientTimeoutMs(options.timeoutMs, DEFAULT_TIMEOUT_MS);
    this.username = options.username ?? "";
    this.password = options.password ?? "";
    this.category = options.category ?? null;
    this.savePath = options.savePath ?? null;
    this.logger = options.logger ?? loggerFor("clients.qbittorrent");
    this.http = createHttpClient({
      baseUrl: this.baseUrl,
      timeoutMs,
      // The adapter made exactly one attempt per exchange and recovered a
      // stale session itself, so the shared client's retry count stays zero.
      retries: 0,
      // A WebUI redirect is not a qBittorrent API answer.
      maxRedirects: 0,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
    this.folderPort = {
      listFolders: () => this.listFolders(),
      createFolder: (name, path) => this.createCategory(name, path),
      updateFolder: (name, path) => this.editCategory(name, path),
    };
  }

  async test(): Promise<void> {
    await this.configurationRead("version");
  }

  /** Fixed WebUI configuration reads, sharing the download client's login. */
  async configurationRead(operation: keyof typeof CONFIGURATION_READS): Promise<string> {
    const [path, what] = CONFIGURATION_READS[operation];
    try {
      const response = await this.send(path, { method: "GET" }, what);
      if (response.status !== 200) {
        throw this.refusal(response.status, retryAfterMs(response.headers.get("retry-after")), what);
      }
      return this.body(response, what);
    } catch (error) {
      throw configurationFailure(error, what);
    }
  }

  /**
   * False means another writer created the category first.
   *
   * `savePath` is Web API 2.1.0+; our own creation always supplies the
   * media-type sub-folder, so a category is never merely a label.
   */
  async createCategory(name: string, savePath?: string): Promise<boolean> {
    const what = "creating the category";
    const form = new URLSearchParams({ category: name });
    if (savePath !== undefined && savePath.length > 0) form.set("savePath", savePath);
    try {
      const response = await this.send(
        "/api/v2/torrents/createCategory",
        {
          method: "POST",
          body: form.toString(),
          headers: { "content-type": "application/x-www-form-urlencoded" },
          mutating: true,
        },
        what,
      );
      if (response.status === 200 || response.status === 201 || response.status === 204) {
        if (this.categories !== null) this.categories.set(name, savePath ?? "");
        return true;
      }
      throw this.refusal(response.status, retryAfterMs(response.headers.get("retry-after")), what);
    } catch (error) {
      if (error instanceof RefusedAnswer && error.status === 409) return false;
      throw configurationFailure(error, what);
    }
  }

  /**
   * Move an existing category to another folder (Web API 2.1.0+).
   *
   * Only an explicit repair calls this; provisioning never silently rewrites a
   * destination someone configured.
   */
  async editCategory(name: string, savePath: string): Promise<void> {
    const what = "updating the category";
    const form = new URLSearchParams({ category: name, savePath });
    try {
      const response = await this.send(
        "/api/v2/torrents/editCategory",
        {
          method: "POST",
          body: form.toString(),
          headers: { "content-type": "application/x-www-form-urlencoded" },
          mutating: true,
        },
        what,
      );
      if (response.status !== 200 && response.status !== 201 && response.status !== 204) {
        throw this.refusal(response.status, retryAfterMs(response.headers.get("retry-after")), what);
      }
      if (this.categories !== null) this.categories.set(name, savePath);
    } catch (error) {
      throw configurationFailure(error, what);
    }
  }

  /** Every named category with the folder it owns; read fresh for a plan. */
  async listFolders(): Promise<readonly ClientFolder[]> {
    const map = await this.categoryMap();
    this.categories = map;
    return [...map.entries()]
      .map(([name, path]) => ({ name, path: path.length > 0 ? path : null }))
      .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  }

  /**
   * The download root this client writes into: the configured provider path
   * when one exists, otherwise qBittorrent's own `save_path` preference.
   */
  async defaultDownloadPath(): Promise<string | null> {
    const configured = this.savePath?.trim() ?? "";
    if (configured.length > 0) return configured;
    if (this.clientDefaultPath !== undefined) return this.clientDefaultPath;
    const payload = parseClientJson(
      await this.configurationRead("preferences"),
      "the preferences response",
    );
    const record = asRecord(payload);
    const path = record === null ? "" : asString(record["save_path"])?.trim() ?? "";
    this.clientDefaultPath = path.length > 0 ? path : null;
    return this.clientDefaultPath;
  }

  async list(): Promise<readonly ClientItem[]> {
    const entries = await this.entries();
    return entries.map((entry) => entry.item);
  }

  async get(id: string): Promise<ClientItem | null> {
    const wanted = id.trim().toLowerCase();
    if (wanted.length === 0) return null;

    // Filtered listing: a poll on a box holding hundreds of finished torrents
    // must not fetch every row, and the observation path needs no file list.
    for (const row of await this.rows(wanted)) {
      if (!row.hashes.has(wanted)) continue;
      // Files are the import manifest: worth one request only once the payload
      // is whole, and never on a poll of a seeding box.
      const files = row.state === "finished" ? await this.filesFor(row.id) : [];
      return clientItem({ ...this.itemFor(row), files });
    }
    return null;
  }

  async add(request: AddRequest): Promise<AddResult> {
    assertTorrentPayload(request.payload);
    const link = request.link?.trim() ?? "";
    if (link.length === 0 && request.payload === undefined) {
      throw new ClientError("rejected", "a torrent link or payload is required");
    }

    const hash = link.length === 0 ? null : infoHashFromMagnet(link);
    // A snapshot is also what identifies a URL add afterwards: qBittorrent
    // returns no id from `torrents/add`, so a new row is the only evidence.
    const before = await this.rows();
    if (hash !== null) {
      for (const row of before) {
        if (row.hashes.has(hash)) {
          this.logger.debug("torrent added", { hash, duplicate: true });
          return { id: row.id, duplicate: true };
        }
      }
    }

    const fields: Record<string, string> = {};
    if (link.length > 0 && request.payload === undefined) fields["urls"] = link;
    const category = request.category ?? this.category;
    let categoryPath = "";
    let plantedCategory = category;
    if (category !== null) {
      const resolved = await this.categoryName(category);
      plantedCategory = resolved;
      fields["category"] = resolved;
      categoryPath = this.categories?.get(resolved) ?? "";
    }
    // A category that owns a save path is the instruction that says where the
    // download goes; the provider's default would override it with the same
    // folder for every media type. A pathless category still gets its own
    // media sub-folder — the add itself carries it — and an explicit request
    // path always wins.
    let savePath: string | null;
    if (request.savePath !== undefined) {
      savePath = request.savePath;
    } else if (categoryPath.length > 0) {
      savePath = null;
    } else if (plantedCategory !== null) {
      let base: string | null = this.savePath;
      if (base === null) {
        try {
          base = await this.defaultDownloadPath();
        } catch {
          base = null;
        }
      }
      savePath = joinDownloadPath(base, folderNameForCategory(plantedCategory));
    } else {
      savePath = this.savePath;
    }
    if (savePath !== null) fields["savepath"] = savePath;
    if (request.paused === true) fields["paused"] = "true";
    if (request.tags !== undefined && request.tags.length > 0) {
      fields["tags"] = request.tags.join(",");
    }

    const outbound =
      request.payload === undefined
        ? {
            body: new URLSearchParams(fields).toString(),
            headers: { "content-type": "application/x-www-form-urlencoded" },
          }
        : multipartForm(fields, {
            field: "torrents",
            filename: request.payload.filename,
            contentType: request.payload.contentType,
            bytes: request.payload.bytes,
          });

    let response: HttpResponse;
    try {
      response = await this.send(
        "/api/v2/torrents/add",
        {
          method: "POST",
          body: outbound.body,
          headers: outbound.headers,
          mutating: true,
        },
        "adding a torrent",
      );
    } catch (error) {
      if (error instanceof RefusedAnswer && (error.status === 415 || error.status === 409)) {
        throw new ClientError(
          "rejected",
          `the client refused the torrent (HTTP ${error.status})`,
        );
      }
      throw error;
    }
    const body = this.body(response, "the add response");

    if (response.status !== 200 && response.status !== 202) {
      throw this.refusal(
        response.status,
        retryAfterMs(response.headers.get("retry-after")),
        "adding a torrent",
      );
    }
    // An older client reports a refused link in the body with a 200.
    if (body.trim() === "Fails.") {
      throw new ClientError("rejected", "the client refused the torrent");
    }

    const id = await this.idAfterAdd(hash, before, request.name, request.tags);
    this.logger.debug("torrent added", { hash, duplicate: false });
    return { id, duplicate: false };
  }

  /**
   * File an existing torrent under a category.
   *
   * qBittorrent matches categories case-sensitively, so the requested name is
   * resolved to the client's spelling and created (with its media sub-folder)
   * when missing. An unknown hash still answers 200, so a caller that needs
   * presence should read the torrent first.
   */
  async setCategory(id: string, category: string): Promise<void> {
    const hash = normaliseTorrentHash(id);
    if (hash === null) throw new ClientError("rejected", "a torrent hash is required");
    const name = category.trim();
    if (name.length === 0) throw new ClientError("rejected", "a category name is required");
    const resolved = await this.categoryName(name);

    // A hybrid torrent may be named by its v2 hash, which is not the id the
    // endpoint accepts, so an alias is resolved to the listed id first.
    let target = hash;
    if (hash.length === 64) {
      for (const row of await this.rows()) {
        if (row.hashes.has(hash)) {
          target = row.id;
          break;
        }
      }
    }

    const form = new URLSearchParams({ hashes: target, category: resolved });
    const what = `moving ${target} to category ${resolved}`;
    const response = await this.send(
      "/api/v2/torrents/setCategory",
      {
        method: "POST",
        body: form.toString(),
        headers: { "content-type": "application/x-www-form-urlencoded" },
        mutating: true,
      },
      what,
    );
    this.body(response, "the set-category response");
    if (response.status !== 200) {
      throw this.refusal(response.status, retryAfterMs(response.headers.get("retry-after")), what);
    }
  }

  async remove(id: string, options: RemoveOptions = {}): Promise<void> {
    // Only a hash is forwarded: `hashes=all` would delete every torrent the
    // client holds, and an id that is not a hash cannot name one.
    const hash = normaliseTorrentHash(id);
    if (hash === null) return;

    // A hybrid torrent may be named by its v2 hash, which is not the id the
    // delete endpoint accepts, so an alias is resolved to the listed id first.
    let target = hash;
    if (hash.length === 64) {
      for (const row of await this.rows()) {
        if (row.hashes.has(hash)) {
          target = row.id;
          break;
        }
      }
    }

    const form = new URLSearchParams({
      hashes: target,
      deleteFiles: options.deleteFiles === true ? "true" : "false",
    });
    const response = await this.send(
      "/api/v2/torrents/delete",
      {
        method: "POST",
        body: form.toString(),
        headers: { "content-type": "application/x-www-form-urlencoded" },
      },
      `removing ${target}`,
    );
    this.body(response, "the remove response");
    // An unknown hash still answers 200, so removal needs no presence check.
    if (response.status !== 200) {
      throw this.refusal(
        response.status,
        retryAfterMs(response.headers.get("retry-after")),
        `removing ${target}`,
      );
    }
  }

  private async rows(filter?: string): Promise<readonly TorrentRow[]> {
    const query =
      filter === undefined || filter.length === 0
        ? ""
        : `?hashes=${encodeURIComponent(filter)}`;
    const response = await this.send(
      `/api/v2/torrents/info${query}`,
      { method: "GET" },
      "listing torrents",
    );
    const text = this.body(response, "the torrent list");
    if (response.status !== 200) {
      throw this.refusal(
        response.status,
        retryAfterMs(response.headers.get("retry-after")),
        "listing torrents",
      );
    }

    const parsed = parseClientJson(text, "the torrent list");
    if (!Array.isArray(parsed)) {
      throw new ClientError("unavailable", "the client sent a torrent list that is not an array");
    }

    const rows: TorrentRow[] = [];
    for (const value of parsed) {
      const row = readTorrent(value);
      if (row !== null) rows.push(row);
    }
    return rows;
  }

  private async entries(): Promise<readonly TorrentEntry[]> {
    const rows = await this.rows();
    // A listing is a cheap state read. File manifests cost one request per
    // torrent, so they are fetched only when a finished job is asked for by id,
    // which is the import path.
    return rows.map((row) => ({ row, item: this.itemFor(row) }));
  }

  /**
   * The client's own spelling of a category, created once when it is missing.
   *
   * qBittorrent matches categories case-sensitively, so sending `movies` to a
   * client that holds `Movies` would make a second category and a second
   * folder. Reading the list once is enough for this to reuse the existing
   * name; a miss is created with the sub-folder this media type expects, and a
   * failure is logged and the requested name is still sent — the add is the
   * operation that matters.
   */
  private async categoryName(name: string): Promise<string> {
    try {
      this.categories ??= await this.categoryMap();
      for (const known of this.categories.keys()) {
        if (known.toLowerCase() === name.toLowerCase()) return known;
      }
      const savePath = await this.categorySavePath(name);
      await this.createCategory(name, savePath);
      this.categories.set(name, savePath ?? "");
      return name;
    } catch (error) {
      this.logger.warn("the category could not be prepared; the requested name was sent", {
        clientId: this.id,
        category: name,
        error: error instanceof Error ? error.message : String(error),
      });
      return name;
    }
  }

  /** Category name to its save path; the default category's empty name is skipped. */
  private async categoryMap(): Promise<Map<string, string>> {
    const payload = parseClientJson(
      await this.configurationRead("categories"),
      "the categories response",
    );
    const record = asRecord(payload);
    const map = new Map<string, string>();
    if (record !== null) {
      for (const [name, value] of Object.entries(record)) {
        if (name.length === 0) continue;
        const entry = asRecord(value);
        const path = entry === null ? "" : asString(entry["savePath"])?.trim() ?? "";
        map.set(name, path);
      }
    }
    return map;
  }

  /**
   * The sub-folder a created category should own: the configured download root
   * or the client's own default, plus our canonical folder for a media
   * category (or the category's own name for a custom one).
   */
  private async categorySavePath(name: string): Promise<string | undefined> {
    let base: string | null;
    try {
      base = await this.defaultDownloadPath();
    } catch {
      return undefined;
    }
    return joinDownloadPath(base, folderNameForCategory(name)) ?? undefined;
  }

  private itemFor(row: TorrentRow): ClientItem {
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

  /**
   * The import manifest for one finished job. Kept off `get()` so the poller
   * never pays for it; a caller that is about to import asks for it once.
   */
  async files(id: string): Promise<readonly ClientFile[]> {
    return this.filesFor(id.trim().toLowerCase());
  }

  private async filesFor(hash: string): Promise<readonly ClientFile[]> {
    let response: HttpResponse;
    try {
      response = await this.send(
        `/api/v2/torrents/files?hash=${encodeURIComponent(hash)}`,
        { method: "GET" },
        "listing torrent files",
      );
    } catch (error) {
      // A torrent removed between the listing and this call is absent, not an
      // outage: the next poll will simply not list it.
      if (error instanceof RefusedAnswer && error.status === 404) return [];
      throw error;
    }
    const text = this.body(response, "the torrent file list");
    if (response.status !== 200) {
      throw this.refusal(
        response.status,
        retryAfterMs(response.headers.get("retry-after")),
        "listing torrent files",
      );
    }
    if (text.trim().length === 0) return [];

    const parsed = parseClientJson(text, "the torrent file list");
    if (!Array.isArray(parsed)) {
      throw new ClientError("unavailable", "the client sent a file list that is not an array");
    }

    const files: ClientFile[] = [];
    for (const value of parsed) {
      const record = asRecord(value);
      if (record === null) continue;
      const name = asString(record["name"])?.trim() ?? "";
      if (name.length === 0) continue;
      files.push({
        name,
        sizeBytes: nonNegative(record["size"]) ?? 0,
        progress: clampUnit(asNumber(record["progress"]) ?? 1),
      });
    }
    return files;
  }

  private async idAfterAdd(
    hash: string | null,
    before: readonly TorrentRow[],
    name: string | undefined,
    tags: readonly string[] | undefined,
  ): Promise<string> {
    const known = new Set(before.map((row) => row.id));

    for (const [attempt, delayMs] of ADD_LOOKUP_DELAYS_MS.entries()) {
      if (delayMs > 0) await sleep(delayMs);
      const rows = await this.rows();

      if (hash !== null) {
        for (const row of rows) {
          if (row.hashes.has(hash)) return row.id;
        }
        if (attempt < ADD_LOOKUP_DELAYS_MS.length - 1) continue;
        // The client accepted the hash, so it is the id even when the client
        // has not indexed the torrent yet. That also means the next poll may
        // legitimately see no job yet, which the manager must tolerate.
        return hash;
      }

      const fresh = rows.filter((row) => !known.has(row.id));
      const only = fresh.length === 1 ? fresh[0] : undefined;
      if (only !== undefined) return only.id;
      // A payload add has no link to match. The marker the manager planted in
      // the tags is the identity it wrote, so it beats a title the client may
      // rewrite.
      const tagged =
        tags === undefined || tags.length === 0
          ? []
          : fresh.filter((row) => tags.some((tag) => row.tags.includes(tag)));
      const byTag = tagged.length === 1 ? tagged[0] : undefined;
      if (byTag !== undefined) return byTag.id;
      const named = fresh.filter((row) => row.name === name);
      const byName = named.length === 1 ? named[0] : undefined;
      if (byName !== undefined) return byName.id;
    }

    // The job may exist; the adapter just cannot name it. That is an unknown
    // outcome, which the manager must never retry as a refusal.
    throw new ClientError(
      "unavailable",
      "the client accepted the link but did not name the new torrent",
    );
  }

  private async send(path: string, spec: RequestSpec, what: string): Promise<HttpResponse> {
    await this.ensureLogin();
    try {
      return await this.dispatch(path, spec, what);
    } catch (error) {
      if (!(error instanceof RefusedAnswer) || error.status !== 403) throw error;

      // A 403 is "this cookie is no longer accepted". One fresh login, one
      // retry; anything after that is the caller's problem, not a login storm.
      this.logger.warn("re-login after 403", { clientId: this.id });
      this.cookie = null;
      await this.ensureLogin();
      return await this.dispatch(path, spec, what);
    }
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
    const form = new URLSearchParams({
      username: this.username,
      password: this.password,
    }).toString();

    const response = await this.dispatch(
      "/api/v2/auth/login",
      {
        method: "POST",
        body: form,
        headers: { "content-type": "application/x-www-form-urlencoded" },
      },
      "signing in",
    );
    const body = this.body(response, "the sign-in response");

    if (response.status !== 200 && response.status !== 204) {
      throw this.refusal(
        response.status,
        retryAfterMs(response.headers.get("retry-after")),
        "signing in",
      );
    }

    const cookie = sessionCookie(response.headers);
    // Never echo the credentials back: the message is the whole diagnosis.
    if (body.trim() === "Fails." || cookie === null) {
      throw new ClientError("auth", "qBittorrent refused the sign-in; check the credentials");
    }
    this.cookie = cookie;
    this.logger.debug("login succeeded", { clientId: this.id });
  }

  private body(response: HttpResponse, what: string): string {
    try {
      return response.text();
    } catch (error) {
      throw new ClientError(
        "unavailable",
        `reading ${what} failed: ${messageOf(error)}`,
        { cause: error },
      );
    }
  }

  /** One exchange; every failure leaves here in the port's own vocabulary. */
  private async dispatch(
    path: string,
    spec: RequestSpec,
    what: string,
  ): Promise<HttpResponse> {
    const headers: Record<string, string> = {
      ...spec.headers,
      // qBittorrent rejects a request whose Referer does not match Host, which
      // is how it defends the API against cross-site form posts.
      referer: this.origin,
    };
    if (this.cookie !== null) headers["cookie"] = this.cookie;

    try {
      return await this.http.request({
        url: `${this.baseUrl}${path}`,
        method: spec.method,
        headers,
        ...(spec.body === undefined ? {} : { body: spec.body }),
        mutating: spec.mutating === true,
        maxBytes: CONFIG.http.maxJsonBytes.default,
      });
    } catch (error) {
      throw this.translate(error, path, spec, what);
    }
  }

  private translate(
    error: unknown,
    path: string,
    spec: RequestSpec,
    what: string,
  ): ClientError {
    if (!HttpError.is(error)) {
      return new ClientError("unavailable", `the request to ${path} failed: ${messageOf(error)}`, {
        cause: error,
        mayHaveLanded: spec.mutating === true,
      });
    }
    // A body read that failed after the headers arrived is a read failure, not
    // an answer from the client — even though the status was a 2xx.
    if (
      error.kind === "too-large" ||
      (error.status !== null && error.status >= 200 && error.status < 300)
    ) {
      return new ClientError(
        "unavailable",
        `reading ${what} failed: ${messageOf(error.cause ?? error)}`,
        { cause: error },
      );
    }
    if (error.status !== null) {
      return this.refusal(error.status, error.retryAfterMs, what);
    }
    return new ClientError(
      "unavailable",
      `the request to ${path} failed: ${messageOf(error.cause ?? error)}`,
      { cause: error, mayHaveLanded: spec.mutating === true },
    );
  }

  private refusal(status: number, retryAfter: number | null, what: string): RefusedAnswer {
    if (status === 429) {
      return new RefusedAnswer(
        status,
        "rate-limited",
        `${what}: the client is rate limiting requests (HTTP 429)`,
        retryAfter === null ? {} : { retryAfterMs: retryAfter },
      );
    }
    if (status === 401 || status === 403) {
      return new RefusedAnswer(
        status,
        "auth",
        `${what}: the client refused the session (HTTP ${status})`,
      );
    }
    return new RefusedAnswer(status, "unavailable", `${what}: the client answered HTTP ${status}`);
  }
}
