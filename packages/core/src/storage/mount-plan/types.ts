/** Where Docker runs. The wizard asks it because this process cannot see it. */
export const MOUNT_ENVIRONMENTS = [
  "linux",
  "proxmox-vm",
  "proxmox-lxc",
  "nas-host",
  "docker-desktop",
  "windows",
] as const;
export type MountEnvironment = (typeof MOUNT_ENVIRONMENTS)[number];

/** How the share reaches the container. */
export const MOUNT_STYLES = ["compose-volume", "host-mount", "docker-run", "lxc-bind"] as const;
export type MountStyle = (typeof MOUNT_STYLES)[number];
export const MOUNT_ACCESS_MODES = ["ro", "rw"] as const;
export type MountAccessMode = (typeof MOUNT_ACCESS_MODES)[number];

/**
 * The credentials file is filled in on the machine that mounts the share.
 */
export type MountPlanAuth =
  | { readonly kind: "guest" }
  | {
      readonly kind: "account";
      readonly username: string;
      readonly domain?: string;
    }
  | { readonly kind: "nfs" };

/** The ids the container sees; `file_mode`/`dir_mode` are CIFS-only. */
export interface MountPlanIds {
  readonly uid: number;
  readonly gid: number;
  readonly fileMode?: string;
  readonly dirMode?: string;
}

/** The autofs choices a host mount measured; absent means no `x-systemd` options. */
export interface MountPlanPlatform {
  readonly autofs: boolean;
  readonly idleTimeout: string;
  readonly mountTimeout: string;
}

/** The names a Compose override is written against. */
export interface MountPlanCompose {
  readonly service: string;
  readonly baseFile: string;
  readonly volumeName: string;
}

/** The CT a `pct set` names. */
export interface MountPlanLxc {
  readonly id: string;
  readonly unprivileged: boolean;
}

export interface MountPlanInput {
  readonly share: { readonly protocol: "smb" | "nfs"; readonly name: string; readonly path?: string };
  /** The device address the plan names. */
  readonly host: string;
  readonly environment: MountEnvironment;
  readonly style: MountStyle;
  readonly containerPath: string;
  readonly hostPath?: string;
  /** Bind a folder that already exists on the Docker or Proxmox host. */
  readonly existing?: boolean;
  readonly auth: MountPlanAuth;
  /** The NAS's reported policy and the operator's requested mode are independent. */
  readonly readOnly?: boolean;
  readonly mode?: MountAccessMode;
  readonly ids: MountPlanIds;
  readonly smb?: { readonly vers: "2.0.2" | "2.1" | "3.0" | "3.0.2" | "3.1.1"; readonly addressKind: "ip" | "name" };
  readonly platform?: MountPlanPlatform;
  readonly compose?: MountPlanCompose;
  readonly lxc?: MountPlanLxc;
  readonly nfs?: { readonly vers: string };
  /** Paths that must not be mounted over; defaults to `["/data"]`. */
  readonly forbiddenTargets?: readonly string[];
  /** Roots already configured per purposeful path, for the collision refusal. */
  readonly configuredRoots?: readonly string[];
  /**
   * What the route detected about this process. Absent in a pure test; the
   * warning is still emitted when the caller names Docker Desktop directly.
   */
  readonly runtime?: { readonly container: boolean; readonly dockerDesktop: boolean };
}

export interface MountPlanFile {
  readonly name: string;
  readonly mediaType: string;
  readonly language: "yaml" | "sh" | "conf" | "text";
  readonly content: string;
}

export interface MountPlanRefusal {
  readonly field: string;
  readonly reason: string;
  readonly suggestion?: string;
}

export interface MountPlan {
  readonly environment: MountEnvironment;
  readonly style: MountStyle;
  readonly files: readonly MountPlanFile[];
  readonly steps: readonly string[];
  readonly warnings: readonly string[];
  readonly refusals: readonly MountPlanRefusal[];
}

