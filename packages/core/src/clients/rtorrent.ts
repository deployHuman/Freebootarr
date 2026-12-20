/**
 * rTorrent XML-RPC adapter.
 *
 * Three facts shape this file. rTorrent has **no authentication of its own**:
 * its RPC socket trusts whoever can reach it, so the operator must put it
 * behind a reverse proxy, and the optional basic-auth pair here is for that
 * proxy — never a claim that rTorrent checked it. It has **no state word**:
 * every client state is derived from a handful of flags and byte counts, and
 * the derivation is written out below because there is nothing to translate
 * from. And its identifiers are uppercase info hashes, which is also the only
 * name `d.erase` and the per-download methods accept, so ids are kept exactly
 * as `d.hash` reports them.
 *
 * The derivation, in order:
 *
 * | Evidence | State | Why |
 * | --- | --- | --- |
 * | `d.is_hash_checking` = 1 | `queued` | the payload is being verified; nothing is importable |
 * | `d.is_active` = 1, `d.complete` = 1 | `finished` | whole and seeding |
 * | `d.is_active` = 1, `d.complete` = 0 | `downloading` | bytes are arriving |
 * | stopped, `d.message` begins `Error` | `failed` | rTorrent's only failure signal |
 * | stopped, `d.complete` = 1 | `finished` | a person stopped a complete torrent |
 * | stopped, `d.complete` = 0 | `paused` | a person stopped it |
 *
 * A stopped torrent with any other message stays `paused`: people stop torrents
 * with tracker warnings attached, and reading a warning as a failure would
 * re-download good releases. rTorrent has no queue of its own either, so
 * `queued` only ever means "hashing" here.
 *
 * The adapter reports; it never decides. Seeding, deletion and retry policy
 * live above it.
 */

import { CONFIG } from "../config/index.js";
import type { DownloadProtocol } from "../domain.js";
import {
  createHttpClient,
  type HttpClient,
  type HttpResponse,
} from "../http/index.js";
import type { Logger } from "../logs/logger.js";
import { loggerFor } from "../logs/root.js";
import {
  V1_INFO_HASH_LENGTHS,
  infoHashFromMagnet,
  normaliseTorrentHash,
} from "../torrent/hash.js";
import { resolveDownloadDestination } from "../downloads/folders.js";
import {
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
import { clampUnit, coerceNonNegative, coerceNumber } from "./values.js";

export interface RtorrentOptions {
  id?: string | undefined;
  /** e.g. `http://127.0.0.1:5000`; the RPC endpoint is `/RPC2` under it. */
  baseUrl: string;
  /**
   * Basic auth for the reverse proxy rTorrent must sit behind. rTorrent itself
   * has no credentials; sending these to a bare rTorrent does nothing.
   */
  username?: string | undefined;
  password?: string | undefined;
  /** Applied to `add()` as `d.custom1`, the customary rTorrent label. */
  category?: string | undefined;
  savePath?: string | undefined;
  timeoutMs?: number | undefined;
  fetch?: typeof fetch | undefined;
  /** Injectable so a test can pass `NOOP_LOGGER`; defaults to the process root. */
  logger?: Logger | undefined;
}

/** The shared transport's ceiling; referenced from config, never re-typed. */
export const DEFAULT_TIMEOUT_MS = CONFIG.http.timeoutMs.default;

const RPC_PATH = "/RPC2";

/**
 * The listing's fields, in the order the multicall returns them. `d.ratio` is
 * deliberately absent: its unit differs between rTorrent versions, so the
 * ratio is derived from `d.up.total / d.size_bytes` instead of trusting a
 * scaled integer.
 */
const LIST_FIELDS = [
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

interface RtorrentTorrent {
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

interface RpcOptions {
  /** Names the operation, so a failure never has to print the request. */
  readonly what: string;
  /** A call that changes client state; a timeout may have been applied. */
  readonly mutating?: boolean;
}

interface RpcResponse {
  readonly fault: { readonly code: number; readonly message: string } | null;
  readonly value: unknown;
}

/** Thrown only inside this file; the public failures are `ClientError`s. */
class MalformedXml extends Error {}

class XmlCursor {
  private index: number;
  private readonly xml: string;
  constructor(xml: string) {
    this.xml = xml;
    this.index = 0;
  }

  skipSpace(): void {
    while (this.index < this.xml.length && /\s/.test(this.xml[this.index] ?? "")) {
      this.index += 1;
    }
  }

  startsWith(token: string): boolean {
    return this.xml.startsWith(token, this.index);
  }

  take(token: string): boolean {
    if (!this.startsWith(token)) return false;
    this.index += token.length;
    return true;
  }

  expect(token: string): void {
    if (!this.take(token)) {
      throw new MalformedXml(`expected ${token} at offset ${this.index}`);
    }
  }

  until(token: string): string {
    const end = this.xml.indexOf(token, this.index);
    if (end < 0) throw new MalformedXml(`expected ${token} after offset ${this.index}`);
    const text = this.xml.slice(this.index, end);
    this.index = end + token.length;
    return text;
  }
}

function decodeEntities(value: string): string {
  if (!value.includes("&")) return value;
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity: string) => {
    const named: Record<string, string> = {
      amp: "&",
      lt: "<",
      gt: ">",
      quot: '"',
      apos: "'",
    };
    const lower = entity.toLowerCase();
    if (lower.startsWith("#x")) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isNaN(code) ? match : String.fromCodePoint(code);
    }
    if (lower.startsWith("#")) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isNaN(code) ? match : String.fromCodePoint(code);
    }
    return named[lower] ?? match;
  });
}

/**
 * Reads one `<value>`. Only the elements rTorrent sends are understood, and no
 * entity or DTD is ever resolved, so a hostile torrent name cannot become a
 * second request.
 */
function parseValue(cursor: XmlCursor): unknown {
  cursor.expect("<value>");
  cursor.skipSpace();

  let value: unknown;
  if (cursor.take("<nil/>")) {
    value = null;
  } else if (cursor.take("<string>")) {
    value = decodeEntities(cursor.until("</string>"));
  } else if (cursor.take("<i8>")) {
    value = Number(cursor.until("</i8>"));
  } else if (cursor.take("<i4>")) {
    value = Number(cursor.until("</i4>"));
  } else if (cursor.take("<int>")) {
    value = Number(cursor.until("</int>"));
  } else if (cursor.take("<double>")) {
    value = Number(cursor.until("</double>"));
  } else if (cursor.take("<boolean>")) {
    value = cursor.until("</boolean>").trim() === "1";
  } else if (cursor.take("<base64>")) {
    value = cursor.until("</base64>");
  } else if (cursor.take("<dateTime.iso8601>")) {
    value = cursor.until("</dateTime.iso8601>");
  } else if (cursor.take("<array>")) {
    value = parseArray(cursor);
  } else if (cursor.take("<struct>")) {
    value = parseStruct(cursor);
  } else {
    cursor.skipSpace();
    // An untagged value is the empty string: `<value></value>` is legal.
    value = "";
  }

  cursor.skipSpace();
  cursor.expect("</value>");
  return value;
}

function parseArray(cursor: XmlCursor): unknown[] {
  cursor.skipSpace();
  cursor.expect("<data>");
  cursor.skipSpace();
  const values: unknown[] = [];
  while (!cursor.startsWith("</data>")) {
    values.push(parseValue(cursor));
    cursor.skipSpace();
  }
  cursor.expect("</data>");
  cursor.skipSpace();
  cursor.expect("</array>");
  return values;
}

function parseStruct(cursor: XmlCursor): Record<string, unknown> {
  const record: Record<string, unknown> = {};
  cursor.skipSpace();
  while (!cursor.startsWith("</struct>")) {
    cursor.expect("<member>");
    cursor.skipSpace();
    cursor.expect("<name>");
    const name = decodeEntities(cursor.until("</name>"));
    cursor.skipSpace();
    record[name] = parseValue(cursor);
    cursor.skipSpace();
    cursor.expect("</member>");
    cursor.skipSpace();
  }
  cursor.expect("</struct>");
  return record;
}

function parseResponse(text: string): RpcResponse {
  const start = text.indexOf("<methodResponse>");
  const cursor = new XmlCursor(start < 0 ? text : text.slice(start + "<methodResponse>".length));
  cursor.skipSpace();

  if (cursor.take("<fault>")) {
    cursor.skipSpace();
    const fault = parseValue(cursor);
    if (typeof fault !== "object" || fault === null) {
      throw new MalformedXml("a fault without a struct");
    }
    const record = fault as Record<string, unknown>;
    const code = typeof record["faultCode"] === "number" ? record["faultCode"] : 0;
    const message = typeof record["faultString"] === "string" ? record["faultString"] : "";
    return { fault: { code, message }, value: null };
  }

  cursor.expect("<params>");
  cursor.skipSpace();
  cursor.expect("<param>");
  cursor.skipSpace();
  const value = parseValue(cursor);
  return { fault: null, value };
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function encodeValue(value: unknown): string {
  if (value === null) return "<value><nil/></value>";
  if (value instanceof Uint8Array) {
    return `<value><base64>${Buffer.from(value).toString("base64")}</base64></value>`;
  }
  if (typeof value === "string") return `<value><string>${escapeXml(value)}</string></value>`;
  if (typeof value === "boolean") {
    return `<value><boolean>${value ? "1" : "0"}</boolean></value>`;
  }
  if (typeof value === "number") {
    return Number.isInteger(value)
      ? `<value><i8>${value}</i8></value>`
      : `<value><double>${value}</double></value>`;
  }
  if (Array.isArray(value)) {
    return `<value><array><data>${value.map((entry) => encodeValue(entry)).join("")}</data></array></value>`;
  }
  const members = Object.entries(value as Record<string, unknown>)
    .map(
      ([name, entry]) =>
        `<member><name>${escapeXml(name)}</name>${encodeValue(entry)}</member>`,
    )
    .join("");
  return `<value><struct>${members}</struct></value>`;
}

function buildCall(method: string, params: readonly unknown[]): string {
  const parts = params.map((param) => `<param>${encodeValue(param)}</param>`).join("");
  return `<?xml version="1.0"?><methodCall><methodName>${escapeXml(method)}</methodName><params>${parts}</params></methodCall>`;
}

/** The id rTorrent accepts: its uppercase info hash, or nothing. */
function rtorrentHash(id: string): string | null {
  return normaliseTorrentHash(id, V1_INFO_HASH_LENGTHS)?.toUpperCase() ?? null;
}

function asText(value: unknown): string | null {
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
function readTorrent(values: readonly unknown[]): RtorrentTorrent | null {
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
    state = "queued";
    word = "hashing";
  } else if (active && complete) {
    state = "finished";
    word = "seeding";
  } else if (active && !complete) {
    state = "downloading";
    word = "downloading";
  } else if (isErrorMessage(message)) {
    state = "failed";
    word = "stopped";
  } else if (complete) {
    state = "finished";
    word = "stopped, complete";
  } else {
    state = "paused";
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

export class RtorrentClient implements DownloadClient {
  readonly id: string;
  readonly protocol: DownloadProtocol = "torrent";

  private readonly baseUrl: string;
  private readonly authorization: string | null;
  private readonly category: string | null;
  /** The destination for adds that do not name one; null leaves rTorrent's own. */
  private readonly savePath: string | null;
  private readonly http: HttpClient;
  private readonly logger: Logger;

  constructor(options: RtorrentOptions) {
    const id = options.id?.trim() ?? "";
    this.id = id.length > 0 ? id : "rtorrent";

    const endpoint = clientEndpoint(options.baseUrl);
    this.baseUrl = endpoint.baseUrl;

    const timeoutMs = clientTimeoutMs(options.timeoutMs, DEFAULT_TIMEOUT_MS);

    const username = options.username ?? "";
    this.authorization =
      username.length === 0
        ? null
        : `Basic ${Buffer.from(`${username}:${options.password ?? ""}`, "utf8").toString("base64")}`;
    this.category = options.category ?? null;
    const savePath = options.savePath?.trim() ?? "";
    this.savePath = savePath.length === 0 ? null : savePath;
    this.logger = options.logger ?? loggerFor("clients.rtorrent");
    this.http = createHttpClient({
      baseUrl: this.baseUrl,
      timeoutMs,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
  }

  async test(): Promise<void> {
    const methods = await this.rpc("system.listMethods", [], { what: "reading the method list" });
    if (!Array.isArray(methods)) {
      throw new ClientError(
        "unavailable",
        "reading the method list: the client sent a list that is not an array",
      );
    }
    // Proving the one call this adapter depends on is a stronger probe than
    // proving the socket answers: a proxy may front a different daemon.
    if (!methods.includes("d.multicall2")) {
      throw new ClientError(
        "unsupported",
        "rTorrent answered without d.multicall2; the RPC endpoint is not this daemon",
      );
    }
    this.logger.debug("probe succeeded", { clientId: this.id, methods: methods.length });
  }

  async list(): Promise<readonly ClientItem[]> {
    const value = await this.rpc("d.multicall2", ["", "main", ...LIST_FIELDS], {
      what: "listing torrents",
    });
    if (!Array.isArray(value)) {
      throw new ClientError("unavailable", "the client sent a torrent list that is not an array");
    }

    const torrents: ClientItem[] = [];
    for (const row of value) {
      // One unreadable row is one row; failing the listing over it would turn
      // a single bad torrent into an outage for every job on the client.
      const torrent = Array.isArray(row) ? readTorrent(row) : null;
      if (torrent === null) {
        this.logger.warn("skipping a torrent row the adapter cannot read", { clientId: this.id });
        continue;
      }
      torrents.push(clientItem(torrent));
    }
    return torrents;
  }

  async get(id: string): Promise<ClientItem | null> {
    const torrent = await this.readByHash(id);
    return torrent === null ? null : clientItem(torrent);
  }

  /**
   * rTorrent exposes no portable default directory over XML-RPC, so only the
   * configured download path is known. Setting `savePath` is what enables
   * per-media folders for this client.
   */
  async defaultDownloadPath(): Promise<string | null> {
    return this.savePath;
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
        throw new ClientError("rejected", "the link is not a URL rTorrent can fetch");
      }
      if (scheme !== "magnet:" && scheme !== "http:" && scheme !== "https:") {
        // `load.start` also reads a *local path on the daemon's host*, which is
        // a different machine; refusing it keeps the adapter's one meaning.
        throw new ClientError(
          "unsupported",
          `rTorrent loads a magnet or an HTTP torrent; ${scheme} is not one`,
        );
      }
    }

    // The hash a magnet names; a URL add has none until the client fetches it.
    const hash = payload === undefined ? infoHashFromMagnet(link, V1_INFO_HASH_LENGTHS) : null;
    if (hash !== null && (await this.readByHash(hash.toUpperCase())) !== null) {
      this.logger.debug("torrent added", { hash, duplicate: true });
      return { id: hash.toUpperCase(), duplicate: true };
    }

    // `d.custom1` is written after the add: a URL add has no hash until the
    // daemon has fetched the metainfo, and `identifyNew` finds the row below.
    // Refusing up front made every URL grab with a category fail, which the
    // implied per-media categories turned from a corner into the normal case.
    const category = request.category ?? this.category;
    if ((request.tags ?? []).length > 0) {
      this.logger.debug("rTorrent has no tag field; tags were not planted", { clientId: this.id });
    }

    // A URL add has no id until the daemon names the torrent, so the listing
    // before the call is what can turn "something new appeared" into an id.
    const before = hash === null ? await this.hashes() : null;

    if (payload !== undefined) {
      await this.rpc("load.raw_start", ["", payload.bytes], {
        what: "adding a torrent from a payload",
        mutating: true,
      });
    } else {
      await this.rpc("load.start", ["", link], { what: "adding a torrent", mutating: true });
    }

    let added = hash?.toUpperCase() ?? null;
    if (added === null && before !== null) {
      added = await this.identifyNew(before, request.name);
    }
    if (added === null) {
      // The job may exist; the adapter just cannot name it. That is an unknown
      // outcome, which the manager must reconcile rather than resend.
      throw new ClientError(
        "unavailable",
        "adding a torrent: the client accepted the link but did not name the torrent",
        { mayHaveLanded: true },
      );
    }

    const savePath = await resolveDownloadDestination({
      ...(request.savePath === undefined ? {} : { requestedSavePath: request.savePath }),
      configuredPath: this.savePath,
      category,
      defaultPath: () => this.defaultDownloadPath(),
    });
    if (savePath !== null) {
      await this.bestEffort("d.directory.set", [added, savePath], added, "the destination was not set");
    }

    if (category !== null) {
      await this.bestEffort("d.custom1.set", [added, category], added, "its label was not written");
    }

    this.logger.debug("torrent added", { hash: added, duplicate: false });
    return { id: added, duplicate: false };
  }

  /**
   * A post-add embellishment (save path, label) that must not fail the grab.
   *
   * The torrent is already loaded at this point. Throwing would tell the
   * manager the job never landed, and it would resend a duplicate; rTorrent's
   * own default path is a usable outcome, so the failure is logged instead.
   */
  private async bestEffort(
    method: string,
    params: readonly string[],
    hash: string,
    consequence: string,
  ): Promise<void> {
    try {
      await this.rpc(method, [...params], { what: method, mutating: true });
    } catch (error) {
      this.logger.warn(`${method} failed for ${hash}; ${consequence}`, {
        clientId: this.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async remove(id: string, options: RemoveOptions = {}): Promise<void> {
    const hash = rtorrentHash(id);
    // An id that cannot name a download is never sent, and an absent one is
    // already removed: `d.erase` faults on a hash it does not hold.
    if (hash === null) return;
    if ((await this.readByHash(hash)) === null) return;
    if (options.deleteFiles === true) {
      // `d.erase` drops the torrent from the session and leaves the data on
      // disk; there is no RPC that deletes it, and pretending otherwise would
      // report a deletion that never happened.
      throw new ClientError(
        "unsupported",
        "rTorrent cannot delete downloaded data over RPC; remove the torrent, then the files separately",
      );
    }
    await this.rpc("d.erase", [hash], { what: `removing ${hash}`, mutating: true });
  }

  private async hashes(): Promise<ReadonlySet<string>> {
    const value = await this.rpc("d.multicall2", ["", "main", "d.hash="], {
      what: "listing torrents",
    });
    const hashes = new Set<string>();
    if (!Array.isArray(value)) return hashes;
    for (const row of value) {
      if (!Array.isArray(row)) continue;
      const hash = normaliseTorrentHash(asText(row[0]), V1_INFO_HASH_LENGTHS)?.toUpperCase() ?? "";
      if (hash.length > 0) hashes.add(hash);
    }
    return hashes;
  }

  private async identifyNew(
    before: ReadonlySet<string>,
    name: string | undefined,
  ): Promise<string | null> {
    const value = await this.rpc("d.multicall2", ["", "main", "d.hash=", "d.name="], {
      what: "listing torrents",
    });
    if (!Array.isArray(value)) return null;

    const fresh: { hash: string; name: string }[] = [];
    for (const row of value) {
      if (!Array.isArray(row)) continue;
      const hash = normaliseTorrentHash(asText(row[0]), V1_INFO_HASH_LENGTHS)?.toUpperCase() ?? "";
      if (hash.length === 0 || before.has(hash)) continue;
      fresh.push({ hash, name: asText(row[1])?.trim() ?? "" });
    }
    if (fresh.length === 1) return fresh[0]?.hash ?? null;
    if (name === undefined) return null;
    const named = fresh.filter((entry) => entry.name === name.trim());
    // More than one new torrent with the requested name is ambiguous; guessing
    // would link the grab to whichever row the daemon happened to list first.
    return named.length === 1 ? (named[0]?.hash ?? null) : null;
  }

  private async readByHash(id: string): Promise<RtorrentTorrent | null> {
    const hash = rtorrentHash(id);
    if (hash === null) return null;

    // One request, one download: `system.multicall` is the only way to read
    // the fields of one hash without fetching the whole listing.
    const calls = LIST_FIELDS.map((methodName) => ({ methodName, params: [hash] }));
    const value = await this.rpc("system.multicall", [calls], { what: "reading a torrent" });
    if (!Array.isArray(value)) {
      throw new ClientError(
        "unavailable",
        "reading a torrent: the client sent a response that is not an array",
      );
    }

    const values = value.map((entry): unknown => (Array.isArray(entry) ? entry[0] : undefined));
    // A hash the daemon does not hold faults every call in the set; that is
    // absence, not an outage.
    if (values[0] === undefined) return null;
    return readTorrent(values);
  }

  private async rpc(
    method: string,
    params: readonly unknown[],
    options: RpcOptions,
  ): Promise<unknown> {
    const mutating = options.mutating === true;
    const headers: Record<string, string> = { "content-type": "text/xml" };
    if (this.authorization !== null) headers["authorization"] = this.authorization;

    let response: HttpResponse;
    try {
      response = await this.http.request({
        url: `${this.baseUrl}${RPC_PATH}`,
        method: "POST",
        headers,
        body: buildCall(method, params),
        mutating,
        // A read is idempotent and may be retried by the transport; a mutation
        // is not, because a second load is a second download if the first won.
        retryable: !mutating,
        maxBytes: CONFIG.http.maxJsonBytes.default,
      });
    } catch (error) {
      throw this.translate(error, options.what, mutating);
    }

    let parsed: RpcResponse;
    try {
      parsed = parseResponse(response.text());
    } catch (error) {
      throw new ClientError(
        "unavailable",
        `${options.what}: the client sent a response that is not XML-RPC`,
        { cause: error },
      );
    }
    if (parsed.fault !== null) {
      throw new ClientError(
        "rejected",
        `${options.what}: ${parsed.fault.message.length > 0 ? parsed.fault.message : `fault ${parsed.fault.code}`}`,
      );
    }
    return parsed.value;
  }

  private translate(error: unknown, what: string, mutating: boolean): ClientError {
    return translateHttpError(error, what, mutating, {
      auth: "the proxy in front of rTorrent refused the credentials",
      rateLimited: "the proxy in front of rTorrent",
      unreachable: "rTorrent",
    });
  }
}
