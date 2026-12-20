/**
 * Shared types for the storage routes: what the router needs from the saved
 * devices, the browse transport's input and answer, and the device view a read
 * returns.
 */

import type {
  FsRootCandidate,
  MountEntry,
  StorageDeviceInput,
  StorageDevicePatch,
  StorageDeviceRecord,
  StorageShare,
  createMountAccessCheck,
  scanStorageHost,
} from "@freebootarr/core";
import type { SetupState } from "../setup.js";

/** What the router needs from the saved devices; `StorageStore` satisfies it. */
export interface StorageBackend {
  list(options?: { readonly includeArchived?: boolean }): StorageDeviceRecord[];
  get(id: string): StorageDeviceRecord | null;
  save(input: StorageDeviceInput): StorageDeviceRecord;
  /** A scan's write: a GUID that matches a forgotten row revives it in place. */
  record(input: StorageDeviceInput): StorageDeviceRecord;
  touch(id: string, patch: StorageDevicePatch): StorageDeviceRecord | null;
  archive(id: string): StorageDeviceRecord;
}

/** One browse request: the device, and the credential the operator typed once. */
export interface StorageBrowseInput {
  readonly device: StorageDeviceRecord;
  readonly username?: string | undefined;
  readonly password?: string | undefined;
  readonly domain?: string | undefined;
  readonly apiKey?: string | undefined;
}

/**
 * A browse answer. A refusal is a sentence from the device's side of the
 * conversation, not an HTTP failure: the operator's typo must not read as a
 * broken server.
 */
export interface StorageBrowseAnswer {
  readonly shares: readonly StorageShare[];
  readonly refusal?: string | undefined;
}

export type StorageBrowse = (input: StorageBrowseInput) => Promise<StorageBrowseAnswer>;

/**
 * Whether a saved mount is still usable in this process.
 *
 * Derived on read and never stored: a remount has to show without re-saving the
 * device, and a stale row that says "mounted" would be the exact lie this field
 * exists to prevent. `unknown` says only that there is no saved plan.
 */
export type StorageMountState = "mounted" | "missing" | "unknown";

/**
 * The answer shape: the stored row plus what its planned mount resolves to now.
 * The record itself is untouched, so nothing here is a schema change.
 */
export interface StorageDeviceView extends StorageDeviceRecord {
  readonly mountState: StorageMountState;
}

export interface StorageDeps {
  readonly store: StorageBackend;
  /** Defaults to the real scan; a spec injects recorded answers. */
  readonly scanStorage?: typeof scanStorageHost;
  /** Defaults to the real HTTPS transports; a spec never opens a socket. */
  readonly browse?: StorageBrowse;
  /**
   * The mounts a saved plan is compared against. Injected so a route spec hands
   * over a table instead of whatever this host has mounted; the default is the
   * real listing.
   */
  readonly mounts?: () => Promise<readonly FsRootCandidate[]>;
  readonly mountTable?: () => Promise<readonly MountEntry[]>;
  readonly configuredFolders?: SetupState["roots"];
  readonly checkMountAccess?: ReturnType<typeof createMountAccessCheck>;
}
