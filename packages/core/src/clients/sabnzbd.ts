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
 *
 * The class is the facade the port sees: protocol words, answer parsing,
 * queue/history mapping, add/control operations and the transport live beside
 * it under `./sabnzbd/` so each responsibility has one module while the
 * adapter's behaviour stays in one place to read.
 */

import { DOWNLOAD_PROTOCOL, type DownloadProtocol } from "../domain.js";
import { createHttpClient, type HttpClient } from "../http/index.js";
import type { Logger } from "../logs/logger.js";
import { loggerFor } from "../logs/root.js";
import { clientEndpoint, clientTimeoutMs } from "./transport.js";
import {
  type AddRequest,
  type AddResult,
  type ClientFile,
  type ClientItem,
  type DownloadClient,
  type RemoveOptions,
} from "./types.js";
import { asString } from "./values.js";
import { getItem, listItems } from "./sabnzbd/mapping.js";
import {
  addJob,
  addNzbPayload,
  listJobFiles,
  removeJob,
  type SabClientContext,
  type SabNzbAddOptions,
  type SabNzbPayload,
} from "./sabnzbd/operations.js";
import { SabTransport } from "./sabnzbd/transport.js";

export { mapSabnzbdState } from "./sabnzbd/protocol.js";
export type { SabPhase } from "./sabnzbd/protocol.js";
export { SLOTS_MAX_PAGES, SLOTS_PAGE_SIZE } from "./sabnzbd/mapping.js";
export type { SabNzbAddOptions, SabNzbPayload } from "./sabnzbd/operations.js";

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

export class SabnzbdClient implements DownloadClient {
  readonly id: string;
  readonly protocol: DownloadProtocol = DOWNLOAD_PROTOCOL.usenet;

  private readonly category: string | null;
  private readonly transport: SabTransport;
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

    const timeoutMs = clientTimeoutMs(options.timeoutMs);

    this.category = options.category ?? null;
    const http =
      options.http ??
      createHttpClient({
        baseUrl: endpoint.baseUrl,
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      });
    this.logger = options.logger ?? loggerFor("clients.sabnzbd");
    this.transport = new SabTransport({ apiKey, http });
  }

  async test(): Promise<void> {
    const version = await this.transport.call("version", {}, { what: "reading the version" });
    // `version` needs no key, so it proves the address and nothing else; a
    // keyed read is what proves the credential.
    await this.transport.call("queue", {}, { what: "reading the queue" });
    this.logger.debug("probe succeeded", {
      clientId: this.id,
      version: asString(version["version"]) ?? "unknown",
    });
  }

  async list(): Promise<readonly ClientItem[]> {
    return listItems(this.transport);
  }

  async get(id: string): Promise<ClientItem | null> {
    return getItem(this.transport, id);
  }

  async add(request: AddRequest): Promise<AddResult> {
    return addJob(this.context(), request);
  }

  /**
   * The upload path for `{ kind: "nzb", bytes }`: the bytes become a multipart
   * part and nothing is written to a temporary file. A file path would make
   * the adapter depend on the indexer and the client sharing a filesystem, and
   * no boundary here promises that.
   */
  async addNzb(payload: SabNzbPayload, options: SabNzbAddOptions = {}): Promise<AddResult> {
    return addNzbPayload(this.context(), payload, options);
  }

  async remove(id: string, options: RemoveOptions = {}): Promise<void> {
    return removeJob(this.context(), id, options);
  }

  /**
   * SABnzbd's article-level file list, for a caller that asks for it. `get()`
   * and `list()` never pay for it: a completed job is reported as one folder
   * (`contentPath`), and `get_files` is documented for a queued job.
   */
  async files(id: string): Promise<readonly ClientFile[]> {
    return listJobFiles(this.context(), id);
  }

  private context(): SabClientContext {
    return {
      clientId: this.id,
      category: this.category,
      logger: this.logger,
      transport: this.transport,
      recent: this.recent,
    };
  }
}
