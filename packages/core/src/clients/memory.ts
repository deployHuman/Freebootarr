/**
 * A reference adapter, not a download engine.
 *
 * It exists for three reasons: the conformance checks need a known-good
 * implementation, tests need deterministic transitions without a network, and
 * a new adapter author can read the whole port implemented in one small file.
 */

import { DOWNLOAD_PROTOCOL, type DownloadProtocol } from "../domain.js";
import {
  CLIENT_STATE,
  ClientError,
  clientItem,
  type AddRequest,
  type AddResult,
  type ClientItem,
  type ClientItemInput,
  type ClientErrorKind,
  type ClientState,
  type DownloadClient,
  type RemoveOptions,
} from "./types.js";

export interface MemoryClientOptions {
  id?: string;
  protocol?: DownloadProtocol;
}

export type ClientItemPatch = Partial<Omit<ClientItem, "id" | "name" | "state">>;

export class MemoryClient implements DownloadClient {
  readonly id: string;
  readonly protocol: DownloadProtocol;

  private readonly items = new Map<string, ClientItem>();
  private readonly links = new Map<string, string>();
  private sequence = 0;
  private failure: ClientError | null = null;

  constructor(options: MemoryClientOptions = {}) {
    const id = options.id?.trim() ?? "";
    this.id = id.length > 0 ? id : "memory";
    this.protocol = options.protocol ?? DOWNLOAD_PROTOCOL.torrent;
  }

  /** Test hook: the next call rejects once with this error. */
  failWith(kind: ClientErrorKind, message = "injected failure"): void {
    this.failure = new ClientError(kind, message);
  }

  clearFailure(): void {
    this.failure = null;
  }

  /** Seeds a job directly, as if the client already held it. */
  seed(input: ClientItemInput): ClientItem {
    const item = clientItem(input);
    this.items.set(item.id, item);
    return item;
  }

  /** Moves a job between canonical states; the test's stand-in for a poller. */
  advance(id: string, state: ClientState, patch: ClientItemPatch = {}): ClientItem {
    const current = this.items.get(id);
    if (current === undefined) {
      throw new ClientError("rejected", `no such job: ${id}`);
    }
    const next = clientItem({
      ...current,
      ...patch,
      id: current.id,
      name: current.name,
      state,
    });
    this.items.set(id, next);
    return next;
  }

  async test(): Promise<void> {
    this.check();
  }

  async list(): Promise<readonly ClientItem[]> {
    this.check();
    return [...this.items.values()];
  }

  async get(id: string): Promise<ClientItem | null> {
    this.check();
    return this.items.get(id) ?? null;
  }

  async add(request: AddRequest): Promise<AddResult> {
    this.check();

    const link = request.link?.trim() ?? "";
    if (link.length === 0) {
      throw new ClientError("rejected", "link must be a non-empty string");
    }

    const existing = this.links.get(link);
    if (existing !== undefined) {
      return { id: existing, duplicate: true };
    }

    this.sequence += 1;
    const id = `${this.id}-${this.sequence}`;
    const item = clientItem({
      id,
      name: request.name?.trim() || link,
      state: request.paused === true ? CLIENT_STATE.paused : CLIENT_STATE.queued,
      progress: 0,
      savePath: request.savePath ?? null,
      detail: request.category === undefined ? null : `category: ${request.category}`,
      tags: request.tags ?? [],
    });

    this.items.set(id, item);
    this.links.set(link, id);
    return { id, duplicate: false };
  }

  async remove(id: string, _options: RemoveOptions = {}): Promise<void> {
    this.check();
    this.items.delete(id);
    for (const [link, mapped] of this.links) {
      if (mapped === id) this.links.delete(link);
    }
  }

  async removeTags(id: string, tags: readonly string[]): Promise<void> {
    this.check();
    const current = this.items.get(id);
    if (current === undefined) return;
    const remove = new Set(tags);
    this.items.set(id, clientItem({
      ...current,
      tags: current.tags.filter((tag) => !remove.has(tag)),
    }));
  }

  private check(): void {
    if (this.failure === null) return;
    const failure = this.failure;
    this.failure = null;
    throw failure;
  }
}
