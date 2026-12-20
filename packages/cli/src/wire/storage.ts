/** Saved storage devices, their shares and the generated mount plan. */
import type { StoragePurpose } from "./setup.js";

/**
 * Mirrors `packages/server/src/storage.ts` and the records it sends from
 * `packages/core/src/storage/`. Field names are the server's, not a local
 * spelling: a client that renamed `lastSeenAt` would read `undefined` from a
 * route that works.
 */

export type StorageProtocol = "smb" | "nfs" | "webdav";

export type StorageConfidence = "confirmed" | "possible";

/** A share a device listed, or a person recorded. */
export interface StorageShareView {
  protocol: StorageProtocol;
  /** The share's name as the device spells it — for NFS, the export path. */
  name: string;
  path?: string;
  comment?: string;
  /** `anonymous` listed without a credential; `restricted` asked for one. */
  access: "anonymous" | "restricted" | "unknown";
  readOnly?: boolean;
}

export interface StorageEvidenceView {
  seen: string;
  strength: "confirm" | "hint";
}

export type StorageEnvironment =
  | "linux"
  | "proxmox-vm"
  | "proxmox-lxc"
  | "nas-host"
  | "docker-desktop"
  | "windows";

export type StorageStyle = "compose-volume" | "host-mount" | "docker-run" | "lxc-bind";

/** How a share was set up, as `mount_json` remembers it. The auth is a kind, never a credential. */
export interface StorageMountView {
  environment: StorageEnvironment;
  style: StorageStyle;
  hostPath?: string;
  containerPath: string;
  auth: "guest" | "account" | "nfs";
  /** The share the plan was made for, so a diagnostic can name it. */
  share?: string;
  plannedAt: string;
}

/** One saved device: the scan's snapshot plus the store's timestamps. */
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
  evidence: StorageEvidenceView[];
  mount?: StorageMountView;
  /**
   * Whether the path this device was set up for is visible to this process now.
   * Absent on an older server, which reads as unknown — never as missing.
   */
  mountState?: "mounted" | "missing" | "unknown";
  confidence: StorageConfidence;
  discoveredAt: string;
  lastSeenAt: string;
  archivedAt?: string;
}

/** One device a re-probe named, with the evidence that named it. */
export interface StorageCandidateView {
  host: string;
  name?: string;
  vendor: string;
  label: string;
  product?: string;
  confidence: StorageConfidence;
  protocols: StorageProtocol[];
  shares: StorageShareView[];
  evidence: StorageEvidenceView[];
}

/** A service that answered while no probe could name its device. */
export interface StorageScanAnswerView {
  host: string;
  protocol: "http" | "tls" | "smb" | "nfs";
  /** Absent for ONC RPC, where portmapper assigns the port. */
  port?: number;
  detail: string;
}

/** What one host's storage probes produced; `refresh` returns it beside the row. */
export interface StorageScanOutcomeView {
  candidates: StorageCandidateView[];
  answers: StorageScanAnswerView[];
  /** Every probe attempted, including a refusal. */
  probes: number;
}

export interface StorageListResponse {
  devices: StorageDeviceView[];
}

export interface StorageMountsResponse {
  mounts: {
    path: string;
    source: string;
    share: { protocol: "smb" | "nfs"; host: string; name: string };
    mode: "ro" | "rw" | "unknown";
    usedBy: (StoragePurpose | "library")[];
    suggestedPurpose?: StoragePurpose;
    matches: { deviceId: string; protocol: StorageProtocol; name: string }[];
  }[];
}

interface MountPermissionView {
  status: "allowed" | "denied" | "read-only" | "unavailable" | "timed-out";
  code?: string;
}

export interface StorageMountCheckResponse {
  path: string;
  mode: "ro" | "rw" | "unknown" | null;
  identity: { uid: number | null; gid: number | null };
  access: { read: MountPermissionView; write: MountPermissionView } | null;
  command: string;
  script: StorageMountPlanFileView;
  deployEnv?: StorageMountPlanFileView;
}

export interface StorageDeviceResponse {
  device: StorageDeviceView;
}

/** `POST /api/storage/:id/refresh`: the updated row and what the probe said. */
export interface StorageRefreshResponse {
  device: StorageDeviceView;
  found: StorageScanOutcomeView;
}

/**
 * `POST /api/storage/:id/browse`: the shares, or the device's own refusal
 * sentence. A refusal is an answer, not a broken server, but the CLI exits 1
 * because the listing the operator asked for did not happen.
 */
export interface StorageBrowseResponse {
  shares: StorageShareView[];
  refusal?: string;
}

export interface StorageMountPlanFileView {
  name: string;
  mediaType: string;
  language: "yaml" | "sh" | "conf" | "text";
  content: string;
}

export interface StorageMountPlanRefusalView {
  field: string;
  reason: string;
  suggestion?: string;
}

/** `GET /api/storage/:id/mount-plan`: the generated bundle, never applied. */
export interface StorageMountPlanView {
  environment: StorageEnvironment;
  style: StorageStyle;
  files: StorageMountPlanFileView[];
  steps: string[];
  warnings: string[];
  refusals: StorageMountPlanRefusalView[];
}

export interface StorageMountPlanResponse {
  plan: StorageMountPlanView;
}
