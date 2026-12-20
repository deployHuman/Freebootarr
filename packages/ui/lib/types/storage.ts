import type { MediaType } from "./decisions-events";

/** What a mounted share can become: a library root or the download folder. */
export type StoragePurpose = MediaType | "download";

/** The share behind a mount, as the kernel reported its source. */
export interface ShareSource {
  protocol: "smb" | "nfs";
  host: string;
  name: string;
}

/**
 * `GET /api/setup/storage/suggestions`: a mounted share that looks like a
 * library root. `reason` is part of the answer, so a row can say why it exists.
 */
export interface StorageRootSuggestion {
  purpose: StoragePurpose;
  path: string;
  source: string;
  share: ShareSource;
  mountTarget: string;
  writable: boolean;
  readOnly: boolean;
  matchedBy: "share-name" | "path-name";
  reason: string;
}

export interface SetupStorageResponse {
  suggestions: StorageRootSuggestion[];
}

/** The protocol a storage device serves. */
export type StorageProtocol = "smb" | "nfs" | "webdav";

/** How a share's listing was obtained; `unknown` is a share a person recorded. */
export type StorageShareAccess = "anonymous" | "restricted" | "unknown";

/** One share a device listed, as the storage routes report it. */
export interface StorageShareView {
  protocol: StorageProtocol;
  /** The share's name as the device spells it — for NFS, the export path. */
  name: string;
  path?: string;
  comment?: string;
  access: StorageShareAccess;
  readOnly?: boolean;
}

/** Where Docker runs. The wizard asks it because the server cannot see it. */
export type StorageMountEnvironment =
  | "linux"
  | "proxmox-vm"
  | "proxmox-lxc"
  | "nas-host"
  | "docker-desktop"
  | "windows";

/** How the share reaches the container. */
export type StorageMountStyle = "compose-volume" | "host-mount" | "docker-run" | "lxc-bind";

/** The credential kind, never the credential itself where a file is written. */
export type StorageMountAuth = "guest" | "account" | "nfs";

/** The last setup a device was planned for, remembered with the saved row. */
export interface StorageMountView {
  environment: StorageMountEnvironment;
  style: StorageMountStyle;
  hostPath?: string;
  containerPath: string;
  auth: StorageMountAuth;
  /** The share the plan was made for, so a diagnostic can name it. */
  share?: string;
  plannedAt: string;
}

/** One saved device, as the storage routes report it. */
export interface StorageDeviceView {
  id: string;
  name?: string;
  vendor?: string;
  product?: string;
  model?: string;
  serverGuid?: string;
  host: string;
  addresses: string[];
  protocols: StorageProtocol[];
  shares: StorageShareView[];
  evidence: { seen: string; strength: "confirm" | "hint" }[];
  mount?: StorageMountView;
  confidence: "confirmed" | "possible";
  /**
   * Whether the path this device was set up for is visible now. An older
   * server omits it, which reads as `unknown` — not as a failure.
   */
  mountState?: "mounted" | "missing" | "unknown";
  discoveredAt: string;
  lastSeenAt: string;
  archivedAt?: string;
}

/**
 * What a save carries: the snapshot and labels, never the store's timestamps.
 * An omitted optional label keeps the stored value; an empty string clears it.
 */
export interface StorageDeviceInput {
  id?: string;
  name?: string;
  vendor?: string;
  product?: string;
  model?: string;
  serverGuid?: string;
  host: string;
  addresses: string[];
  protocols: StorageProtocol[];
  shares: StorageShareView[];
  evidence: { seen: string; strength: "confirm" | "hint" }[];
  mount?: StorageMountView;
  confidence: "confirmed" | "possible";
}

/** One storage device the optional scan pass named, before it is saved. */
export interface StorageCandidate {
  host: string;
  /** The `.local` or NetBIOS name, when the host gave one. Never invented. */
  name?: string;
  /** The NAS's own identity, when a probe read it; optional on older servers. */
  serverGuid?: string;
  /** The hardware model, when a probe read it; optional on older servers. */
  model?: string;
  vendor: "truenas" | "synology" | "generic";
  /** The catalogue's label for the vendor, or `File server` when nothing named it. */
  label: string;
  product?: string;
  confidence: "confirmed" | "possible";
  protocols: StorageProtocol[];
  shares: StorageShareView[];
  evidence: { seen: string; strength: "confirm" | "hint" }[];
}

export interface StorageListResponse {
  devices: StorageDeviceView[];
}

export interface VisibleStorageMount {
  path: string;
  source: string;
  share: { protocol: "smb" | "nfs"; host: string; name: string };
  mode: "ro" | "rw" | "unknown";
  usedBy: (StoragePurpose | "library")[];
  suggestedPurpose?: StoragePurpose;
  matches: { deviceId: string; protocol: StorageProtocol; name: string }[];
}

export interface StorageMountsResponse {
  mounts: VisibleStorageMount[];
}

export interface MountPermissionView {
  status: "allowed" | "denied" | "read-only" | "unavailable" | "timed-out";
  code?: string;
}

export interface StorageMountCheckResponse {
  path: string;
  mode: VisibleStorageMount["mode"] | null;
  identity: { uid: number | null; gid: number | null };
  access: { read: MountPermissionView; write: MountPermissionView } | null;
  command: string;
  script: MountPlanFileView;
  deployEnv?: MountPlanFileView;
}

export interface StorageDeviceResponse {
  device: StorageDeviceView;
}

/** One file the plan wrote; `content` is the whole file, not a diff. */
export interface MountPlanFileView {
  name: string;
  mediaType: string;
  language: "yaml" | "sh" | "conf" | "text";
  content: string;
}

/** One reason the plan refused to be generated, in the words of the generator. */
export interface MountPlanRefusalView {
  field: string;
  reason: string;
  suggestion?: string;
}

/** The generated bundle: the files, the steps a person follows and the warnings. */
export interface StorageMountPlanResponse {
  plan: {
    environment: StorageMountEnvironment;
    style: StorageMountStyle;
    files: MountPlanFileView[];
    steps: string[];
    warnings: string[];
    refusals: MountPlanRefusalView[];
  };
}
