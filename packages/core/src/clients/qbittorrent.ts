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
 *
 * The class is the facade the port sees: session, category, configuration and
 * torrent exchanges live beside it under `./qbittorrent/` so each responsibility
 * has one module while the adapter's behaviour stays in one place to read.
 */

import { DOWNLOAD_PROTOCOL, type DownloadProtocol } from "../domain.js";
import type { Logger } from "../logs/logger.js";
import { CONFIG } from "../config/index.js";
import { loggerFor } from "../logs/root.js";
import {
  CLIENT_STATE,
  ClientError,
  clientItem,
  type AddRequest,
  type AddResult,
  type ClientFile,
  type ClientFolder,
  type ClientFolderPort,
  type ClientItem,
  type DownloadClient,
  type RemoveOptions,
} from "./types.js";
import {
  assertTorrentPayload,
  clientEndpoint,
  clientTimeoutMs,
} from "./transport.js";
import { asRecord } from "../json.js";
import { asString, parseClientJson } from "./values.js";
import { folderNameForCategory, joinDownloadPath } from "../downloads/folders.js";
import { infoHashFromMagnet, normaliseTorrentHash } from "../torrent/hash.js";
import {
  createCategoryRequest,
  editCategoryRequest,
  readCategoryMap,
} from "./qbittorrent/categories.js";
import { readConfiguration } from "./qbittorrent/configuration.js";
import type { CONFIGURATION_READS } from "./qbittorrent/configuration.js";
import { torrentItem } from "./qbittorrent/mapping.js";
import { multipartForm } from "./qbittorrent/multipart.js";
import { refusal, responseBody, retryAfterMs } from "./qbittorrent/responses.js";
import { HttpQbittorrentSession, type QbittorrentTransport } from "./qbittorrent/session.js";
import {
  listTorrentFiles,
  listTorrentRows,
  removeTorrent,
  removeTorrentTags,
  resolveAddedId,
  sendAddRequest,
  setTorrentCategory,
} from "./qbittorrent/torrents.js";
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

export class QbittorrentClient implements DownloadClient {
  readonly id: string;
  readonly protocol: DownloadProtocol = DOWNLOAD_PROTOCOL.torrent;

  private readonly category: string | null;
  private readonly savePath: string | null;
  private readonly logger: Logger;
  private readonly transport: QbittorrentTransport;

  /**
   * Folder-backed categories, when the client supports them. Exposed as a
   * port so planning and provisioning never special-case the adapter.
   */
  readonly folderPort: ClientFolderPort;

  /** The client's category names and their save paths, read once. */
  private categories: Map<string, string> | null = null;
  /** The client's own save_path preference, read once when needed. */
  private clientDefaultPath: string | null | undefined;

  constructor(options: QbittorrentOptions) {
    const id = options.id?.trim() ?? "";
    this.id = id.length > 0 ? id : "qbittorrent";

    const endpoint = clientEndpoint(options.baseUrl);
    const timeoutMs = clientTimeoutMs(options.timeoutMs, DEFAULT_TIMEOUT_MS);
    this.category = options.category ?? null;
    this.savePath = options.savePath ?? null;
    this.logger = options.logger ?? loggerFor("clients.qbittorrent");
    this.transport = new HttpQbittorrentSession({
      clientId: this.id,
      baseUrl: endpoint.baseUrl,
      origin: endpoint.origin,
      username: options.username ?? "",
      password: options.password ?? "",
      timeoutMs,
      logger: this.logger,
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
    return readConfiguration(this.transport, operation);
  }

  /**
   * False means another writer created the category first.
   *
   * `savePath` is Web API 2.1.0+; our own creation always supplies the
   * media-type sub-folder, so a category is never merely a label.
   */
  async createCategory(name: string, savePath?: string): Promise<boolean> {
    const created = await createCategoryRequest(this.transport, name, savePath);
    if (created && this.categories !== null) this.categories.set(name, savePath ?? "");
    return created;
  }

  /**
   * Move an existing category to another folder (Web API 2.1.0+).
   *
   * Only an explicit repair calls this; provisioning never silently rewrites a
   * destination someone configured.
   */
  async editCategory(name: string, savePath: string): Promise<void> {
    await editCategoryRequest(this.transport, name, savePath);
    if (this.categories !== null) this.categories.set(name, savePath);
  }

  /** Every named category with the folder it owns; read fresh for a plan. */
  async listFolders(): Promise<readonly ClientFolder[]> {
    const map = await readCategoryMap(this.transport);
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
    const rows = await listTorrentRows(this.transport);
    // A listing is a cheap state read. File manifests cost one request per
    // torrent, so they are fetched only when a finished job is asked for by id,
    // which is the import path.
    return rows.map((row) => torrentItem(row));
  }

  async get(id: string): Promise<ClientItem | null> {
    const wanted = id.trim().toLowerCase();
    if (wanted.length === 0) return null;

    // Filtered listing: a poll on a box holding hundreds of finished torrents
    // must not fetch every row, and the observation path needs no file list.
    for (const row of await listTorrentRows(this.transport, wanted)) {
      if (!row.hashes.has(wanted)) continue;
      // Files are the import manifest: worth one request only once the payload
      // is whole, and never on a poll of a seeding box.
      const files =
        row.state === CLIENT_STATE.finished ? await listTorrentFiles(this.transport, row.id) : [];
      return clientItem({ ...torrentItem(row), files });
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
    const before = await listTorrentRows(this.transport);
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

    const response = await sendAddRequest(this.transport, outbound);
    const body = responseBody(response, "the add response");

    if (response.status !== 200 && response.status !== 202) {
      throw refusal(
        response.status,
        retryAfterMs(response.headers.get("retry-after")),
        "adding a torrent",
      );
    }
    // An older client reports a refused link in the body with a 200.
    if (body.trim() === "Fails.") {
      throw new ClientError("rejected", "the client refused the torrent");
    }

    const id = await resolveAddedId(this.transport, hash, before, request.name, request.tags);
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
    await setTorrentCategory(this.transport, hash, resolved);
  }

  async remove(id: string, options: RemoveOptions = {}): Promise<void> {
    await removeTorrent(this.transport, id, options);
  }

  async removeTags(id: string, tags: readonly string[]): Promise<void> {
    await removeTorrentTags(this.transport, id, tags);
  }

  private async categoryName(name: string): Promise<string> {
    try {
      this.categories ??= await readCategoryMap(this.transport);
      for (const known of this.categories.keys()) {
        if (known.toLowerCase() === name.toLowerCase()) return known;
      }
      const savePath = await this.categorySavePath(name);
      await createCategoryRequest(this.transport, name, savePath);
      this.categories.set(name, savePath ?? "");
      return name;
    } catch (error) {
      this.logger.warn("the category could not be prepared; the requested name was sent", {
        clientId: this.id,
        category: name,
        error: messageOf(error),
      });
      return name;
    }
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

  /**
   * The import manifest for one finished job. Kept off `get()` so the poller
   * never pays for it; a caller that is about to import asks for it once.
   */
  async files(id: string): Promise<readonly ClientFile[]> {
    return listTorrentFiles(this.transport, id.trim().toLowerCase());
  }
}
