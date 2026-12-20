/**
 * The configuration half of the qBittorrent integration.
 *
 * Configuration operations use the same WebUI transport as sending and polling
 * torrents. An older integration instance builds that adapter here; a provider
 * row brings the adapter that the provider registry already instantiated.
 *
 * A probe must never return the preferences object. It contains paths and the
 * WebUI configuration, so only the fields the page actually shows are copied
 * out.
 */

import { QbittorrentClient } from "../clients/qbittorrent.js";
import {
  CLIENT_STATES,
  ClientError,
  type ClientItem,
  type ClientState,
} from "../clients/types.js";
import type { Logger } from "../logs/logger.js";
import { IntegrationError } from "./errors.js";
import type { IntegrationInstanceView } from "./instance.js";
import { isRecord, tryParseJson } from "../json.js";
import { folderNameForCategory, joinDownloadPath } from "../downloads/folders.js";
import { isMarkerTag } from "../downloads/grab/intent.js";
import { messageOf } from "../errors.js";

/** The fields of a stored instance this file needs; a full view is assignable. */
export type QbittorrentInstance = Pick<
  IntegrationInstanceView,
  "id" | "kind" | "baseUrl"
> & {
  readonly username?: string;
  readonly category?: string;
};

export interface QbittorrentDeps {
  /** Defaults to `globalThis.fetch`; every test supplies a fake. */
  readonly fetch?: typeof fetch;
  /** Defaults to the process logger inside the adapter. */
  readonly logger?: Logger;
  /** Defaults to the shared HTTP ceiling; a test may shorten it. */
  readonly timeoutMs?: number;
}

export interface QbittorrentProbe {
  readonly version: string;
  readonly apiVersion: string;
  /** Sorted, without the unnamed default category. */
  readonly categories: string[];
  readonly defaultSavePath: string | null;
  readonly queueingEnabled: boolean | null;
}

export interface QbittorrentCategoryResult {
  readonly name: string;
  readonly created: boolean;
  /** The folder the category owns, when one is known. */
  readonly path: string | null;
}

export interface QbittorrentFolder {
  readonly name: string;
  readonly path: string | null;
}

export interface QbittorrentQueueItem {
  readonly id: string;
  readonly name: string;
  readonly state: ClientState;
  readonly progress: number;
  readonly sizeBytes: number | null;
  readonly seeds: number | null;
  readonly peers: number | null;
  /** The client's category, or null for the unnamed default. */
  readonly category: string | null;
  readonly tags: readonly string[];
}

export interface QbittorrentCategoryChange {
  readonly hash: string;
  /** The torrent's name as the client holds it. */
  readonly name: string;
  readonly previousCategory: string | null;
  /** The client's spelling of the category after the change. */
  readonly category: string;
}

export interface QbittorrentQueueSummary {
  readonly total: number;
  readonly byState: Readonly<Record<ClientState, number>>;
  readonly items: QbittorrentQueueItem[];
}

/**
 * The missing "instance → client" factory. Construction validates the kind and
 * the secret; the returned adapter is the same one every download call uses.
 */
export function createQbittorrentClient(
  instance: QbittorrentInstance,
  secret: string,
  deps: QbittorrentDeps = {},
): QbittorrentClient {
  if (instance.kind !== "qbittorrent") {
    throw new IntegrationError(
      "invalid",
      `integration instance ${instance.id} is ${instance.kind}; a qBittorrent client needs qbittorrent`,
    );
  }
  if (typeof secret !== "string" || secret.trim().length === 0) {
    throw new IntegrationError("invalid", "a qBittorrent password is required");
  }

  return new QbittorrentClient({
    id: instance.id,
    baseUrl: instance.baseUrl,
    ...(instance.username === undefined ? {} : { username: instance.username }),
    password: secret,
    ...(instance.category === undefined ? {} : { category: instance.category }),
    ...(deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs }),
    ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
    ...(deps.logger === undefined ? {} : { logger: deps.logger }),
  });
}

function parseJson(text: string, what: string): unknown {
  const parsed = tryParseJson(text);
  if (!parsed.ok) throw new IntegrationError("invalid", `${what} was not JSON`);
  return parsed.value;
}

function categoryNames(payload: unknown): string[] {
  const names = new Set<string>();

  if (Array.isArray(payload)) {
    for (const entry of payload) {
      if (!isRecord(entry)) continue;
      const name = typeof entry.name === "string" ? entry.name.trim() : "";
      if (name.length > 0) names.add(name);
    }
  } else if (isRecord(payload)) {
    // The current API answers with an object keyed by category name; both the
    // key and the value's `name` are present, so either is safe to read.
    for (const [key, value] of Object.entries(payload)) {
      const named = isRecord(value) && typeof value.name === "string" ? value.name.trim() : "";
      const name = named.length > 0 ? named : key.trim();
      if (name.length > 0) names.add(name);
    }
  } else {
    throw new IntegrationError(
      "invalid",
      "the categories response was not an object or an array",
    );
  }

  return [...names].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

function mapClientError(error: unknown): IntegrationError {
  if (IntegrationError.is(error)) return error;
  if (ClientError.is(error)) {
    switch (error.kind) {
      case "auth":
        return new IntegrationError("auth", error.message, { cause: error });
      case "unavailable":
        return new IntegrationError("unavailable", error.message, { cause: error });
      case "rate-limited":
        return new IntegrationError("rate-limited", error.message, {
          cause: error,
          ...(error.retryAfterMs === null ? {} : { retryAfterMs: error.retryAfterMs }),
        });
      default:
        return new IntegrationError("invalid", error.message, { cause: error });
    }
  }
  return new IntegrationError("unavailable", messageOf(error), { cause: error });
}

export class QbittorrentIntegration {
  private readonly client: QbittorrentClient;

  constructor(client: QbittorrentClient);
  constructor(instance: QbittorrentInstance, secret: string, deps?: QbittorrentDeps);
  constructor(clientOrInstance: QbittorrentClient | QbittorrentInstance, secret = "", deps: QbittorrentDeps = {}) {
    this.client = clientOrInstance instanceof QbittorrentClient
      ? clientOrInstance
      : createQbittorrentClient(clientOrInstance, secret, deps);
  }

  private read(operation: Parameters<QbittorrentClient["configurationRead"]>[0]): Promise<string> {
    return this.client.configurationRead(operation).catch((error: unknown) => {
      throw mapClientError(error);
    });
  }

  /** Version, API version, category names and the two safe preference fields. */
  async probe(): Promise<QbittorrentProbe> {
    const version = (await this.read("version")).trim();
    if (version.length === 0) {
      throw new IntegrationError("invalid", "the client sent an empty application version");
    }

    const apiVersion = (await this.read("apiVersion")).trim();
    if (apiVersion.length === 0) {
      throw new IntegrationError("invalid", "the client sent an empty Web API version");
    }

    const categories = await this.categories();
    const preferences = parseJson(
      await this.read("preferences"),
      "the preferences response",
    );
    if (!isRecord(preferences)) {
      throw new IntegrationError("invalid", "the preferences response was not an object");
    }

    return {
      version,
      apiVersion,
      categories,
      defaultSavePath:
        typeof preferences.save_path === "string" ? preferences.save_path : null,
      queueingEnabled:
        typeof preferences.queueing_enabled === "boolean"
          ? preferences.queueing_enabled
          : null,
    };
  }

  async categories(): Promise<string[]> {
    const payload = parseJson(
      await this.read("categories"),
      "the categories response",
    );
    return categoryNames(payload);
  }

  /** Every named category with the folder it owns. */
  async categoryDetails(): Promise<readonly QbittorrentFolder[]> {
    try {
      return (await this.client.folderPort.listFolders()).map(({ name, path }) => ({ name, path }));
    } catch (error) {
      throw mapClientError(error);
    }
  }

  /**
   * Creates the category only when it is missing, with its media sub-folder.
   *
   * An existing spelling is reused case-insensitively so a client that holds
   * `Music` never gains a second `music`. A 409 is the other writer winning
   * the race, which is still the caller's desired end state.
   */
  async ensureCategory(name: string, savePath?: string): Promise<QbittorrentCategoryResult> {
    if (typeof name !== "string" || name.trim().length === 0) {
      throw new IntegrationError("invalid", "a category name is required");
    }
    const category = name.trim();

    let existing: readonly QbittorrentFolder[];
    try {
      existing = await this.categoryDetails();
    } catch (error) {
      if (IntegrationError.is(error)) throw error;
      throw mapClientError(error);
    }
    const match =
      existing.find((folder) => folder.name === category) ??
      existing.find((folder) => folder.name.toLowerCase() === category.toLowerCase());
    if (match !== undefined) return { name: match.name, created: false, path: match.path };

    let targetPath: string | null =
      typeof savePath === "string" && savePath.trim().length > 0 ? savePath.trim() : null;
    if (targetPath === null) {
      try {
        const base = await this.client.defaultDownloadPath();
        targetPath = joinDownloadPath(base, folderNameForCategory(category));
      } catch (error) {
        throw mapClientError(error);
      }
    }

    try {
      const created = await this.client.createCategory(category, targetPath ?? undefined);
      return { name: category, created, path: created ? targetPath : null };
    } catch (error) {
      throw mapClientError(error);
    }
  }

  /**
   * File an existing torrent under a category, creating the category when it
   * does not exist yet. A torrent the client does not hold is a 404-style
   * refusal rather than a silent success: qBittorrent's own endpoint accepts an
   * unknown hash.
   */
  async setTorrentCategory(hash: string, category: string): Promise<QbittorrentCategoryChange> {
    if (typeof category !== "string" || category.trim().length === 0) {
      throw new IntegrationError("invalid", "a category name is required");
    }
    const wanted = category.trim();
    let before: ClientItem | null;
    try {
      before = await this.client.get(hash);
    } catch (error) {
      throw mapClientError(error);
    }
    if (before === null) {
      throw new IntegrationError("not-found", `torrent ${hash} is not in this client`);
    }
    try {
      await this.client.setCategory(hash, wanted);
      const after = await this.client.get(hash);
      return {
        hash,
        name: before.name,
        previousCategory: before.category,
        category: after?.category ?? wanted,
      };
    } catch (error) {
      throw mapClientError(error);
    }
  }

  /**
   * Grouped by the canonical states, so a page never maps a client word.
   * The listing itself is the adapter's job; this only counts what it returned.
   */
  async queueSummary(): Promise<QbittorrentQueueSummary> {
    let listed: readonly ClientItem[];
    try {
      listed = await this.client.list();
    } catch (error) {
      throw mapClientError(error);
    }

    const byState = Object.fromEntries(
      CLIENT_STATES.map((state) => [state, 0]),
    ) as Record<ClientState, number>;
    const items = listed.map((item) => {
      byState[item.state] += 1;
      return {
        id: item.id,
        name: item.name,
        state: item.state,
        progress: item.progress,
        sizeBytes: item.sizeBytes,
        seeds: item.seeds,
        peers: item.peers,
        category: item.category,
        // The correlation tag is an implementation detail of the send path.
        tags: item.tags.filter((tag) => !isMarkerTag(tag)),
      };
    });

    return { total: items.length, byState, items };
  }
}
