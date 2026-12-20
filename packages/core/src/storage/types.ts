/**
 * The vocabulary the mount parser and the suggestion ranker share.
 *
 * `MountRoot` is deliberately the half of `FsRootCandidate` this module reads,
 * so the ranker can be given plain fixtures instead of a filesystem. A
 * suggestion carries its own sentence, because "why this row" is part of the
 * answer rather than UI decoration.
 */
import { type MediaType } from "../domain.js";
import type { StorageShare } from "./scan.js";

export type StoragePurpose = MediaType | "download";

export interface MountEntry {
  readonly source: string;
  readonly target: string;
  readonly fstype: string;
  readonly options: readonly string[];
}

export interface ShareSource {
  readonly protocol: "smb" | "nfs";
  readonly host: string;
  readonly name: string;
}

/** The half of a filesystem candidate this module needs; FsRootCandidate satisfies it. */
export interface MountRoot {
  /** Absolute, as this process sees it. */
  readonly path: string;
  /** A mount target other than `/`: a volume or a bind mount, so it outlives the container. */
  readonly mount: boolean;
  /**
   * Written into the container's own writable layer. Survives a restart, not a
   * recreate — the shape of "I lost my library when I rebuilt the image".
   */
  readonly ephemeral: boolean;
  readonly writable: boolean;
  /** `//host/share` or `host:/export`, as the kernel reported it. */
  readonly source?: string | undefined;
  readonly fstype?: string | undefined;
  /** Which share the source names; absent for a local filesystem. */
  readonly share?: ShareSource | undefined;
}

export interface StorageRootSuggestion {
  readonly purpose: StoragePurpose;
  readonly path: string;
  readonly source: string;
  readonly share: ShareSource;
  readonly mountTarget: string;
  readonly writable: boolean;
  readonly readOnly: boolean;
  readonly matchedBy: "share-name" | "path-name";
  readonly reason: string;
}

export interface StorageSuggestionOptions {
  readonly configured?: Readonly<Partial<Record<StoragePurpose, string>>> | undefined;
}

// ------------------------------------------------------------ saved records

/**
 * How a share was set up on the operator's host, remembered so any client can
 * rebuild the mount panel after a restart. `auth` is the kind, never the
 * credential.
 */
export interface StorageMount {
  readonly environment:
    | "linux"
    | "proxmox-vm"
    | "proxmox-lxc"
    | "nas-host"
    | "docker-desktop"
    | "windows";
  readonly style: "compose-volume" | "host-mount" | "docker-run" | "lxc-bind";
  readonly hostPath?: string;
  readonly containerPath: string;
  /** The share name this plan was made for, so a diagnostic can name it, not just its path. */
  readonly share?: string | undefined;
  readonly auth: "guest" | "account" | "nfs";
  readonly plannedAt: string;
}

/**
 * One saved device and the shares it listed. `shares` is a snapshot of a
 * property of the device, refreshed by a scan, not a set of rows with their own
 * identity. A record with `archivedAt` is a forgotten device: it stays
 * resolvable and is hidden from the default list.
 */
export interface StorageDeviceRecord {
  readonly id: string;
  readonly name?: string;
  readonly vendor?: string;
  readonly product?: string;
  readonly model?: string;
  readonly serverGuid?: string;
  readonly host: string;
  readonly addresses: readonly string[];
  readonly protocols: readonly ("smb" | "nfs" | "webdav")[];
  readonly shares: readonly StorageShare[];
  readonly evidence: readonly { readonly seen: string; readonly strength: "confirm" | "hint" }[];
  readonly mount?: StorageMount;
  readonly confidence: "confirmed" | "possible";
  readonly discoveredAt: string;
  readonly lastSeenAt: string;
  readonly archivedAt?: string;
}

/**
 * What a save carries: the snapshot and labels, never the store's timestamps.
 * An omitted optional label keeps the stored value on update; an empty string
 * clears it.
 */
export interface StorageDeviceInput {
  readonly id?: string;
  readonly name?: string;
  readonly vendor?: string;
  readonly product?: string;
  readonly model?: string;
  readonly serverGuid?: string;
  readonly host: string;
  readonly addresses: readonly string[];
  readonly protocols: readonly ("smb" | "nfs" | "webdav")[];
  readonly shares: readonly StorageShare[];
  readonly evidence: readonly { readonly seen: string; readonly strength: "confirm" | "hint" }[];
  readonly mount?: StorageMount;
  readonly confidence: "confirmed" | "possible";
}
