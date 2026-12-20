/**
 * The download-client port.
 *
 * An adapter owns transport and translation. It must not own policy: which
 * state is terminal, when to retry, when to remove files and how long to seed
 * are decided once, above the adapter, so they cannot differ per client.
 *
 * Every client reports the same five states. A client with richer states
 * collapses them here; a client with fewer synthesises them from progress.
 * `detail` carries the client's own wording for a reason line, never policy.
 *
 * Absence is a return value, not an error. "The client has no such job" and
 * "the client could not answer" are different facts; collapsing them is how a
 * client restart looks like a mass deletion.
 */

import {
  DOWNLOAD_PROTOCOLS,
  isDownloadProtocol,
  type DownloadProtocol,
} from "../domain.js";
import { optionalText, requireText } from "../validators.js";

export const CLIENT_STATES = [
  "queued",
  "downloading",
  "paused",
  "finished",
  "failed",
] as const;
export type ClientState = (typeof CLIENT_STATES)[number];

/** The state names as values, so code never spells a strict state inline. */
export const CLIENT_STATE = {
  queued: "queued",
  downloading: "downloading",
  paused: "paused",
  finished: "finished",
  failed: "failed",
} as const satisfies Readonly<Record<ClientState, ClientState>>;

export function isClientState(value: unknown): value is ClientState {
  return typeof value === "string" && (CLIENT_STATES as readonly string[]).includes(value);
}

/** Finished waits for import; failed waits for a decision. */
export function isTerminalState(state: ClientState): boolean {
  return state === CLIENT_STATE.finished || state === CLIENT_STATE.failed;
}

/**
 * `not-found` is deliberately absent: lookups return null and removal is
 * idempotent, so no caller has to interpret a missing job as a failure.
 */
export const CLIENT_ERROR_KINDS = [
  "auth",
  "unavailable",
  "rate-limited",
  "rejected",
  "no-category",
  "unsupported",
] as const;
export type ClientErrorKind = (typeof CLIENT_ERROR_KINDS)[number];

export function isClientErrorKind(value: unknown): value is ClientErrorKind {
  return typeof value === "string" && (CLIENT_ERROR_KINDS as readonly string[]).includes(value);
}

export interface ClientErrorOptions {
  cause?: unknown;
  retryAfterMs?: number;
  /**
   * True when the request may already have changed something on the client —
   * typically a timeout after an `add` that had been sent. A caller must then
   * reconcile by looking the job up, never fail over: the first job may exist.
   */
  mayHaveLanded?: boolean;
}

export class ClientError extends Error {
  readonly kind: ClientErrorKind;
  readonly retryAfterMs: number | null;
  readonly mayHaveLanded: boolean;

  constructor(kind: ClientErrorKind, message: string, options: ClientErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "ClientError";
    this.kind = kind;
    this.retryAfterMs = options.retryAfterMs ?? null;
    this.mayHaveLanded = options.mayHaveLanded === true;
  }

  static is(error: unknown): error is ClientError {
    return error instanceof ClientError;
  }
}

export interface ClientFile {
  /** Path relative to the download root, as the client reports it. */
  readonly name: string;
  readonly sizeBytes: number;
  /** 0..1; a client without per-file progress reports 1. */
  readonly progress: number;
}

export interface ClientItem {
  readonly id: string;
  readonly name: string;
  readonly state: ClientState;
  /** The client's own state wording, for display only. */
  readonly detail: string | null;
  /** 0..1. */
  readonly progress: number;
  readonly sizeBytes: number | null;
  readonly bytesLeft: number | null;
  readonly seeds: number | null;
  readonly peers: number | null;
  readonly ratio: number | null;
  readonly savePath: string | null;
  readonly contentPath: string | null;
  /** The client's own grouping label, where it has one. */
  readonly category: string | null;
  /** The client's own labels for the job, so a planted marker is observable. */
  readonly tags: readonly string[];
  readonly files: readonly ClientFile[];
}

export type ClientItemInput = Pick<ClientItem, "id" | "name" | "state"> &
  Partial<Omit<ClientItem, "id" | "name" | "state">>;

function optionalNonNegative(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new TypeError(`${field} must be a non-negative finite number`);
  }
  return value;
}

function unitInterval(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new TypeError(`${field} must be between 0 and 1`);
  }
  return value;
}

/** Builds a validated item, so a new adapter cannot invent a sixth state. */
export function clientItem(input: ClientItemInput): ClientItem {
  if (input === null || typeof input !== "object") {
    throw new TypeError("a client item must be an object");
  }
  if (!isClientState(input.state)) {
    throw new TypeError(
      `state must be one of ${CLIENT_STATES.join(", ")} (got ${String(input.state)})`,
    );
  }

  const files = (input.files ?? []).map((file, index) => ({
    name: requireText(file.name, `files[${index}].name`),
    sizeBytes: optionalNonNegative(file.sizeBytes, `files[${index}].sizeBytes`) ?? 0,
    progress: unitInterval(file.progress ?? 1, `files[${index}].progress`),
  }));

  return {
    id: requireText(input.id, "id"),
    name: requireText(input.name, "name"),
    state: input.state,
    detail: optionalText(input.detail, "detail"),
    progress: unitInterval(input.progress ?? 0, "progress"),
    sizeBytes: optionalNonNegative(input.sizeBytes, "sizeBytes"),
    bytesLeft: optionalNonNegative(input.bytesLeft, "bytesLeft"),
    seeds: optionalNonNegative(input.seeds, "seeds"),
    peers: optionalNonNegative(input.peers, "peers"),
    ratio: optionalNonNegative(input.ratio, "ratio"),
    savePath: optionalText(input.savePath, "savePath"),
    contentPath: optionalText(input.contentPath, "contentPath"),
    category: optionalText(input.category, "category"),
    tags: (input.tags ?? []).map((tag, index) => requireText(tag, `tags[${index}]`)),
    files,
  };
}

export interface AddRequest {
  /** A magnet, an NZB URL, or a torrent file fetched by the indexer layer. */
  readonly link: string;
  /**
   * A payload the indexer already fetched with its own session. It is present
   * only when the site's link cannot be fetched by the client itself (a private
   * tracker that needs a login cookie); a client that cannot upload bytes
   * ignores it and keeps the URL form.
   */
  readonly payload?: {
    readonly bytes: Uint8Array;
    readonly filename: string;
    readonly contentType: string;
  };
  readonly name?: string;
  readonly category?: string | undefined;
  readonly savePath?: string;
  readonly paused?: boolean;
  readonly tags?: readonly string[];
}

export interface AddResult {
  readonly id: string;
  /** True when the client already held this job and did not add a second. */
  readonly duplicate: boolean;
}

export interface RemoveOptions {
  /** Deleting data is opt-in; the caller decides, never the adapter. */
  readonly deleteFiles?: boolean;
}

/** A folder-backed category the client holds, with the folder it owns. */
export interface ClientFolder {
  readonly name: string;
  readonly path: string | null;
}

/**
 * Folder-backed categories, for clients whose categories own a directory.
 *
 * This is a separate capability rather than four more methods on the port:
 * Deluge, rTorrent, Transmission and aria2 have no folder-owned category, and
 * SABnzbd's categories live inside its own configuration. Only a client that
 * can answer all three calls gets this port.
 */
export interface ClientFolderPort {
  listFolders(): Promise<readonly ClientFolder[]>;
  /** True when created, false when another writer created it first. */
  createFolder(name: string, path: string): Promise<boolean>;
  /** Moves an existing folder-backed category; used only by explicit repair. */
  updateFolder(name: string, path: string): Promise<void>;
}

export interface DownloadClient {
  readonly id: string;
  readonly protocol: DownloadProtocol;
  /** Throws ClientError when the client is unreachable or refuses credentials. */
  test(): Promise<void>;
  list(): Promise<readonly ClientItem[]>;
  /** Null when the job is absent; throws when the client cannot answer. */
  get(id: string): Promise<ClientItem | null>;
  /** Must not create a second job for a link the client already holds. */
  add(request: AddRequest): Promise<AddResult>;
  /** Idempotent: removing an absent job resolves. */
  remove(id: string, options?: RemoveOptions): Promise<void>;
  /**
   * Removes tags an add planted, where the client can. Optional because
   * several clients ignore tags entirely; an absent method is "cannot", not
   * an error.
   */
  removeTags?(id: string, tags: readonly string[]): Promise<void>;
  /**
   * The download root this client writes into when an add names none: the
   * configured path when one exists, otherwise the client's own default where
   * it can be read. Absent for a client with no folder concept.
   */
  defaultDownloadPath?(): Promise<string | null>;
  /** Present only when the client's categories own a folder. */
  readonly folderPort?: ClientFolderPort;
}

/** Validates a protocol value from an adapter or a plugin manifest. */
export function requireProtocol(value: unknown, field = "protocol"): DownloadProtocol {
  if (!isDownloadProtocol(value)) {
    throw new TypeError(
      `${field} must be one of ${DOWNLOAD_PROTOCOLS.join(", ")} (got ${String(value)})`,
    );
  }
  return value;
}
