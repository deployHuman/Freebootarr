/**
 * SABnzbd adapter.
 *
 * Four facts shape this file. SABnzbd's words are split across two tables — the
 * queue and the history report different status sets, and the same word can
 * mean different things in each — so translation takes the table as an
 * argument instead of guessing from one flat list. Its API key travels as a
 * query parameter, which means it lands in every URL the transport builds; no
 * message, log line or `cause` may carry that URL, and client-provided text is
 * scrubbed against the key before it is repeated. It has no user labels, so a
 * marker cannot be planted and the `nzo_id` returned by an add is the only
 * correlation. And it cannot accept a file path, a magnet or a torrent: an NZB
 * is either a URL the client fetches or bytes this adapter uploads, and nothing
 * is written to disk on either path.
 *
 * The adapter reports; it never decides. Seeding, deletion and retry policy
 * live above it. Usenet has no seeding, so the seed, peer and ratio fields are
 * `null` rather than a fabricated zero. A job's files stay empty: SABnzbd
 * reports a completed download as one folder (`contentPath`), and its
 * article-level list is a separate, opt-in call.
 */

import { createHash, randomUUID } from "node:crypto";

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
  assertPayloadBytes,
  clientEndpoint,
  clientTimeoutMs,
  translateHttpError,
} from "./transport.js";
import { asRecord } from "../json.js";
import {
  asString,
  clampUnit,
  coerceNumber,
  joinedDetail,
  nonNegativeOf,
} from "./values.js";

export interface SabnzbdOptions {
  id?: string | undefined;
  /** e.g. `http://127.0.0.1:8080`; a path prefix such as `/sabnzbd` is allowed. */
  baseUrl: string;
  apiKey: string;
  /** Applied to `add()` unless the request names its own. `*` is SABnzbd's Default. */
  category?: string | undefined;
  timeoutMs?: number | undefined;
  /**
   * The shared transport, or a fake in a test. Passing one means no socket is
   * opened by this adapter, which is the only way a test can prove the key is
   * handled without a network.
   */
  http?: HttpClient | undefined;
  /** Injectable so a test can pass `NOOP_LOGGER` or a collector. */
  logger?: Logger | undefined;
}

/** The NZB itself, as the indexer layer returns it in `{ kind: "nzb", bytes }`. */
export interface SabNzbPayload {
  /** The document, sent as the multipart file part. Nothing touches the disk. */
  readonly bytes: Uint8Array;
  /** Filename SABnzbd records; the job name unless `name` says otherwise. */
  readonly name?: string;
}

export interface SabNzbAddOptions {
  /** Job name; SABnzbd's `nzbname`. */
  readonly name?: string;
  /** Overrides the adapter's configured category. */
  readonly category?: string;
  /** Add with SABnzbd's Paused priority instead of starting it. */
  readonly paused?: boolean;
}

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
    if (QUEUE_QUEUED.has(word)) return "queued";
    if (QUEUE_DOWNLOADING.has(word)) return "downloading";
    if (QUEUE_PAUSED.has(word)) return "paused";
    return "unknown";
  }
  if (HISTORY_FINISHED.has(word)) return "finished";
  if (HISTORY_FAILED.has(word)) return "failed";
  if (HISTORY_WORKING.has(word)) return "downloading";
  return "unknown";
}

/** SABnzbd's delete endpoint reads these as "everything"; an id never means that. */
const SPECIAL_DELETE_VALUES: ReadonlySet<string> = new Set(["all", "failed", "completed"]);

/**
 * A bounded memory of the links and payloads this process has sent. The client
 * is the record; this only answers "is this the same add again?" without a
 * second request. A few kilobytes, not a durable index.
 */
const RECENT_ADDS = 256;

/** SABnzbd's Paused priority; -100 would mean "the category's default". */
const PAUSED_PRIORITY = "-2";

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

/** SABnzbd's `mb` fields are strings in mebibytes; a rounded byte count is all it offers. */
function megabytes(value: unknown): number | null {
  const mb = coerceNumber(value);
  return mb === null || mb < 0 ? null : Math.round(mb * 1024 * 1024);
}

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/**
 * SABnzbd answers a repeat add with "Duplicate NZB" when its own duplicate
 * detection is on. The wording is the only signal the protocol gives, so it is
 * the only one used.
 */
function isDuplicateRefusal(error: unknown): boolean {
  return (
    ClientError.is(error) && error.kind === "rejected" && /duplicate/i.test(error.message)
  );
}

function firstId(body: Record<string, unknown>): string | null {
  const ids = body["nzo_ids"];
  if (!Array.isArray(ids)) return null;
  for (const value of ids) {
    const id = asString(value)?.trim() ?? "";
    if (id.length > 0) return id;
  }
  return null;
}

/**
 * Only one opaque token is ever forwarded to a delete or a lookup. A comma
 * list, an empty value or one of SABnzbd's special words could name more jobs
 * than the caller asked about, so none of them leaves the adapter.
 */
function isJobId(value: string): boolean {
  if (value.length === 0 || value.length > 128) return false;
  if (SPECIAL_DELETE_VALUES.has(value.toLowerCase())) return false;
  return /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value);
}

/**
 * The multipart header is the only place the name is used, and the name comes
 * from a release title: quotes, slashes and newlines would break or extend the
 * header, so they never survive.
 */
function nzbFileName(name: string | undefined): string {
  const base = (name ?? "download")
    .replace(/\.nzb$/i, "")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^[._-]+/, "");
  return `${(base.length > 0 ? base : "download").slice(0, 120)}.nzb`;
}

function multipart(
  fields: Readonly<Record<string, string | undefined>>,
  file: { readonly name: string; readonly bytes: Uint8Array },
): { readonly body: Uint8Array; readonly contentType: string } {
  const boundary = `----freebootarr-${randomUUID()}`;
  const chunks: Uint8Array[] = [];
  const push = (text: string): void => {
    chunks.push(Buffer.from(text, "utf8"));
  };

  for (const [field, value] of Object.entries(fields)) {
    if (value === undefined || value.length === 0) continue;
    const single = value.replace(/[\r\n]+/g, " ").trim();
    if (single.length === 0) continue;
    push(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"\r\n\r\n${single}\r\n`);
  }
  push(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="name"; filename="${file.name}"\r\n` +
      "Content-Type: application/x-nzb\r\n\r\n",
  );
  chunks.push(file.bytes);
  push(`\r\n--${boundary}--\r\n`);

  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

/**
 * A `status: false` answer with no `error`.
 *
 * SABnzbd's add result is one value — its own `ERROR` — for "rejected as a
 * duplicate" and for "could not process this file", and the API sends no text
 * with it. The answer therefore does not say whether a job exists: it is an
 * unknown outcome, not a refusal, and the manager must not fail over into a
 * second download on it.
 */
class UnexplainedRefusal extends ClientError {
  constructor(message: string) {
    super("unavailable", message, { mayHaveLanded: true });
  }
}

/**
 * The port has five states and `unknown` is not one of them. `failed` is the
 * state that waits for a decision, so an unreadable word lands there with
 * SABnzbd's own word in `detail`; it is never `finished`, which would start an
 * import of a payload nobody proved whole.
 */
function stateFor(mapped: ClientState | "unknown"): ClientState {
  return mapped === "unknown" ? "failed" : mapped;
}


interface CallOptions {
  readonly method?: "GET" | "POST";
  /** Named so a failure can identify the operation without printing the URL. */
  readonly what: string;
  /** A request that changes client state; a timeout may have been applied. */
  readonly mutating?: boolean;
  readonly body?: string | Uint8Array;
  readonly contentType?: string;
}

/**
 * SABnzbd's own name for a category, or null for its Default.
 *
 * The Default category is spelled `*` in the API, which is a sentinel rather
 * than a folder name, so it is reported as "no category".
 */
function sabCategory(value: unknown): string | null {
  const name = asString(value)?.trim() ?? "";
  return name.length === 0 || name === "*" ? null : name;
}

export class SabnzbdClient implements DownloadClient {
  readonly id: string;
  readonly protocol: DownloadProtocol = "usenet";

  private readonly apiKey: string;
  private readonly category: string | null;
  private readonly http: HttpClient;
  private readonly logger: Logger;
  private readonly recent = new Map<string, string>();

  constructor(options: SabnzbdOptions) {
    const id = options.id?.trim() ?? "";
    this.id = id.length > 0 ? id : "sabnzbd";

    const endpoint = clientEndpoint(options.baseUrl);

    const apiKey = options.apiKey?.trim() ?? "";
    // The message never repeats the value; a key in an exception is a key in a
    // log the moment someone prints the stack.
    if (apiKey.length === 0) throw new TypeError("apiKey must be a non-empty string");
    this.apiKey = apiKey;

    const timeoutMs = clientTimeoutMs(options.timeoutMs);

    this.category = options.category ?? null;
    this.http =
      options.http ??
      createHttpClient({
        baseUrl: endpoint.baseUrl,
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      });
    this.logger = options.logger ?? loggerFor("clients.sabnzbd");
  }

  async test(): Promise<void> {
    const version = await this.call("version", {}, { what: "reading the version" });
    // `version` needs no key, so it proves the address and nothing else; a
    // keyed read is what proves the credential.
    await this.call("queue", {}, { what: "reading the queue" });
    this.logger.debug("probe succeeded", {
      clientId: this.id,
      version: asString(version["version"]) ?? "unknown",
    });
  }

  async list(): Promise<readonly ClientItem[]> {
    // SABnzbd pages its history. `get(id)` is the exact lookup — the nzo_ids
    // filter — so a finished job outside this page is still observable by id
    // and is not mistaken for a deleted one.
    const [queue, history] = await Promise.all([this.slots("queue"), this.slots("history")]);
    return [...queue, ...history];
  }

  async get(id: string): Promise<ClientItem | null> {
    const target = id.trim();
    if (!isJobId(target)) return null;
    // A job lives in exactly one table. Both lookups are filtered server-side
    // so a box with years of history costs the same as an empty one.
    for (const phase of ["queue", "history"] as const) {
      const items = await this.slots(phase, { nzo_ids: target });
      const match = items.find((item) => item.id === target);
      if (match !== undefined) return match;
    }
    return null;
  }

  async add(request: AddRequest): Promise<AddResult> {
    if ((request.savePath ?? "").trim().length > 0) {
      // SABnzbd has one download directory per category, not per job. Silently
      // dropping a destination is how a download lands where nobody looks.
      throw new ClientError(
        "unsupported",
        "SABnzbd has no per-job download path; set it on the category",
      );
    }

    if (request.payload !== undefined) {
      const payload = request.payload;
      assertPayloadBytes(payload.bytes, "NZB");
      const filename = (payload.filename ?? "").trim().replace(/\.nzb$/i, "");
      const jobName = (request.name ?? filename).trim() || "download";
      const options: SabNzbAddOptions = {
        name: jobName,
        ...(request.category === undefined ? {} : { category: request.category }),
        ...(request.paused === true ? { paused: true } : {}),
      };
      return this.addNzb({ bytes: payload.bytes, name: jobName }, options);
    }

    const link = request.link?.trim() ?? "";
    if (link.length === 0) throw new ClientError("rejected", "an NZB link is required");

    let target: URL;
    try {
      target = new URL(link);
    } catch {
      throw new ClientError("rejected", "the link is not a URL SABnzbd can fetch");
    }
    if (target.protocol !== "http:" && target.protocol !== "https:") {
      // A magnet, a `.torrent` path or a `file:` URL is not something SABnzbd
      // fetches. Saying so is a refusal the manager may fail over; sending it
      // would be a silent no-op on the client.
      throw new ClientError(
        "unsupported",
        `SABnzbd fetches an NZB over http; ${target.protocol} is not one`,
      );
    }

    // SABnzbd has no user labels, so `request.tags` cannot be planted. The
    // nzo_id the add returns is the correlation, and reporting a tag the
    // client does not hold would make the marker look observable when it is
    // not.
    return this.addLink(link, request.name, request.category, request.paused === true);
  }

  /**
   * The upload path for `{ kind: "nzb", bytes }`: the bytes become a multipart
   * part and nothing is written to a temporary file. A file path would make
   * the adapter depend on the indexer and the client sharing a filesystem, and
   * no boundary here promises that.
   */
  async addNzb(payload: SabNzbPayload, options: SabNzbAddOptions = {}): Promise<AddResult> {
    const bytes = payload.bytes;
    assertPayloadBytes(bytes, "NZB");

    const jobName = (options.name ?? payload.name ?? "download").trim() || "download";
    const key = `nzb:${createHash("sha256").update(bytes).digest("hex")}`;
    const file = { name: nzbFileName(options.name ?? payload.name), bytes };

    return this.addWith(key, jobName, async () => {
      const { body, contentType } = multipart(
        {
          nzbname: jobName,
          cat: options.category ?? this.category ?? undefined,
          priority: options.paused === true ? PAUSED_PRIORITY : undefined,
        },
        file,
      );
      return this.call("addfile", {}, {
        method: "POST",
        body,
        contentType,
        what: "adding a download",
        mutating: true,
      });
    });
  }

  async remove(id: string, options: RemoveOptions = {}): Promise<void> {
    const target = id.trim();
    // Never `all`, `failed`, `completed` or a comma list: those would remove
    // jobs the caller never named. An id that cannot name one job removes
    // nothing, which is the idempotent answer the port asks for.
    if (!isJobId(target)) return;

    const delFiles = options.deleteFiles === true ? "1" : "0";
    // A job is in the queue while it downloads and in the history afterwards,
    // and it can move between the two mid-call. Both deletes are idempotent,
    // so asking both is cheaper than guessing and never removes a second job.
    await this.call(
      "queue",
      { name: "delete", value: target, del_files: delFiles },
      { what: `removing ${target}`, mutating: true },
    );
    await this.call(
      "history",
      // Without `archive=0` SABnzbd moves the item to its archive instead of
      // removing it; the port's remove means gone.
      { name: "delete", value: target, del_files: delFiles, archive: "0" },
      { what: `removing ${target}`, mutating: true },
    );
  }

  /**
   * SABnzbd's article-level file list, for a caller that asks for it. `get()`
   * and `list()` never pay for it: a completed job is reported as one folder
   * (`contentPath`), and `get_files` is documented for a queued job.
   */
  async files(id: string): Promise<readonly ClientFile[]> {
    const target = id.trim();
    if (!isJobId(target)) return [];

    let body: Record<string, unknown>;
    try {
      body = await this.call("get_files", { value: target }, {
        what: `listing the files of ${target}`,
      });
    } catch (error) {
      // A job that left the queue between the listing and this call has no
      // article list; that is an absence, not an outage.
      if (ClientError.is(error) && error.kind === "rejected") return [];
      throw error;
    }

    const files = body["files"];
    if (!Array.isArray(files)) return [];

    const result: ClientFile[] = [];
    for (const value of files) {
      const file = asRecord(value);
      if (file === null) continue;
      const name = asString(file["filename"])?.trim() ?? "";
      if (name.length === 0) continue;
      const sizeMb = coerceNumber(file["mb"]);
      const leftMb = coerceNumber(file["mbleft"]);
      const status = asString(file["status"])?.trim() ?? "";
      result.push({
        name,
        sizeBytes: megabytes(file["mb"]) ?? 0,
        progress:
          status === "finished"
            ? 1
            : status === "active" && sizeMb !== null && sizeMb > 0 && leftMb !== null
              ? clampUnit(1 - leftMb / sizeMb)
              : 0,
      });
    }
    return result;
  }

  private async addLink(
    link: string,
    name: string | undefined,
    category: string | undefined,
    paused: boolean,
  ): Promise<AddResult> {
    return this.addWith(`url:${link}`, name, async () =>
      this.call(
        "addurl",
        {
          name: link,
          nzbname: name,
          cat: category ?? this.category ?? undefined,
          priority: paused ? PAUSED_PRIORITY : undefined,
        },
        { what: "adding a download", mutating: true },
      ),
    );
  }

  private async addWith(
    key: string,
    name: string | undefined,
    send: () => Promise<Record<string, unknown>>,
  ): Promise<AddResult> {
    const known = this.recent.get(key);
    if (known !== undefined) {
      const existing = await this.get(known);
      if (existing !== null) return this.adopt(key, existing.id);
      // Removed or imported away since it was added; the memory is stale.
      this.recent.delete(key);
    }

    let body: Record<string, unknown>;
    try {
      body = await send();
    } catch (error) {
      // A duplicate refusal, or the result that conflates duplicate with "could
      // not process", means the job may already be there. Neither may fail
      // over: that would send the same release to a second client.
      if (!(error instanceof UnexplainedRefusal) && !isDuplicateRefusal(error)) throw error;
      const existing = name === undefined ? null : await this.findByName(name);
      if (existing !== null) return this.adopt(key, existing.id);
      if (error instanceof UnexplainedRefusal) throw error;
      throw new ClientError(
        "unavailable",
        "adding a download: the client called it a duplicate but did not name it",
        { mayHaveLanded: true },
      );
    }

    const id = firstId(body);
    if (id !== null) {
      // SABnzbd can also answer `status: true` with the id of a duplicate it
      // moved to its history. The protocol does not distinguish that from a
      // fresh add, so `duplicate` stays false; the id is right either way.
      this.remember(key, id);
      this.logger.debug("job added", { clientId: this.id, id, duplicate: false });
      return { id, duplicate: false };
    }

    // SABnzbd accepts without naming a job when its own duplicate detection
    // suppresses the add. The job is then already there under the name we
    // asked for; adopting it is the only answer that is both true and free of
    // a second download.
    const existing = name === undefined ? null : await this.findByName(name);
    if (existing !== null) return this.adopt(key, existing.id);

    // The request was sent and answered but the id is missing. That is an
    // unknown outcome: resending could create a second job, so the caller has
    // to reconcile by id or by name instead.
    throw new ClientError(
      "unavailable",
      "adding a download: the client accepted it but did not name it",
      { mayHaveLanded: true },
    );
  }

  private adopt(key: string, id: string): AddResult {
    this.remember(key, id);
    this.logger.debug("job already held", { clientId: this.id, id, duplicate: true });
    return { id, duplicate: true };
  }

  private async findByName(name: string): Promise<ClientItem | null> {
    const wanted = name.trim();
    if (wanted.length === 0) return null;
    for (const phase of ["queue", "history"] as const) {
      const items = await this.slots(phase, { search: wanted });
      const match = items.find((item) => item.name === wanted);
      if (match !== undefined) return match;
    }
    return null;
  }

  private remember(key: string, id: string): void {
    this.recent.delete(key);
    this.recent.set(key, id);
    while (this.recent.size > RECENT_ADDS) {
      const oldest = this.recent.keys().next().value;
      if (oldest === undefined) break;
      this.recent.delete(oldest);
    }
  }

  private async slots(
    phase: SabPhase,
    params: Readonly<Record<string, string | undefined>> = {},
  ): Promise<readonly ClientItem[]> {
    const items: ClientItem[] = [];
    // A client that ignores `start` re-serves page one; the id is the only
    // stable thing a slot has, so it is also the dedupe key.
    const seen = new Set<string>();

    for (let page = 0; page < SLOTS_MAX_PAGES; page += 1) {
      const start = page * SLOTS_PAGE_SIZE;
      const body = await this.call(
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
        const item = phase === "queue" ? this.queueItem(value) : this.historyItem(value);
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

  private queueItem(value: unknown): ClientItem | null {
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
      detail: raw.length > 0 ? this.redact(raw) : null,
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

  private historyItem(value: unknown): ClientItem | null {
    const slot = asRecord(value);
    if (slot === null) return null;
    const id = asString(slot["nzo_id"])?.trim() ?? "";
    if (id.length === 0) return null;

    const raw = asString(slot["status"])?.trim() ?? "";
    const name =
      (asString(slot["name"])?.trim() ?? "") || (asString(slot["nzb_name"])?.trim() ?? "");
    const failMessage = this.redact(asString(slot["fail_message"])?.trim() ?? "");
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

  private async call(
    mode: string,
    params: Readonly<Record<string, string | undefined>>,
    options: CallOptions,
  ): Promise<Record<string, unknown>> {
    const query = new URLSearchParams({ mode, output: "json", apikey: this.apiKey });
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value.length === 0) continue;
      query.set(key, value);
    }

    let response: HttpResponse;
    try {
      response = await this.http.request({
        // Relative on purpose: a configured path prefix such as `/sabnzbd`
        // survives, and the key stays in the query where the protocol puts it.
        url: `api?${query.toString()}`,
        method: options.method ?? "GET",
        headers:
          options.contentType === undefined ? undefined : { "content-type": options.contentType },
        body: options.body,
        // A mutating call is never retried: a second add is a second download.
        retryable: options.mutating === true ? false : undefined,
        mutating: options.mutating === true,
        maxBytes: CONFIG.http.maxJsonBytes.default,
      });
    } catch (error) {
      throw this.translate(error, options.what, options.mutating === true);
    }

    return this.decode(response, options.what);
  }

  private decode(response: HttpResponse, what: string): Record<string, unknown> {
    const text = response.text();
    const body = asRecord(tryJson(text));

    if (body !== null) {
      if (body["status"] === false) throw this.refusal(body["error"], what);
      return body;
    }

    // SABnzbd answers a missing or rejected key with `error: API Key ...` as
    // plain text when the request never reached the JSON layer.
    if (/api\s*key/i.test(text)) {
      throw new ClientError("auth", `${what}: SABnzbd refused the API key`);
    }
    if (text.trim().length === 0) {
      // Some mutations answer with an empty body. "No refusal" is not a
      // refusal; a caller that needs a field will find it missing.
      return {};
    }
    throw new ClientError("unavailable", `${what}: the client sent a response that is not JSON`);
  }

  private refusal(value: unknown, what: string): ClientError {
    // Client text is repeated only after the key is scrubbed out of it: a
    // mirroring proxy can echo the query string in an error.
    const message = this.redact(asString(value)?.trim() ?? "");
    if (/api\s*key/i.test(message)) {
      return new ClientError("auth", `${what}: SABnzbd refused the API key`);
    }
    if (/categor/i.test(message)) {
      return new ClientError("no-category", `${what}: ${message}`);
    }
    if (message.length === 0) {
      return new UnexplainedRefusal(`${what}: the client refused it without saying why`);
    }
    return new ClientError("rejected", `${what}: ${message}`);
  }

  private translate(error: unknown, what: string, mutating: boolean): ClientError {
    // The cause chain is deliberately dropped: the shared transport quotes the
    // request it could not finish, and that request carries the API key.
    return translateHttpError(error, what, mutating, {
      auth: "SABnzbd refused the API key",
      rateLimited: "SABnzbd",
      unreachable: "SABnzbd",
      includeCause: false,
    });
  }

  private redact(text: string): string {
    return text.split(this.apiKey).join("[redacted]");
  }
}
