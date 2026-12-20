import type { MountEnvironment, MountStyle } from "./types.js";

export interface EnvironmentRule {
  readonly label: string;
  readonly offered: readonly MountStyle[];
  readonly introduction: string;
}

export const ENVIRONMENTS: Readonly<Record<MountEnvironment, EnvironmentRule>> = {
  linux: {
    label: "Plain Linux",
    offered: ["compose-volume", "host-mount", "docker-run"],
    introduction:
      "These commands mount the share on this host so the container can read it at the target below.",
  },
  "proxmox-vm": {
    label: "Proxmox VM",
    offered: ["compose-volume", "host-mount", "docker-run"],
    introduction:
      "These commands run inside the VM that runs Docker, not on the Proxmox host; a share mounted on the PVE host is invisible to this container.",
  },
  "proxmox-lxc": {
    label: "Proxmox LXC",
    offered: ["lxc-bind"],
    introduction:
      "The PVE host mounts the share and the container binds it: the fstab line and lxc-mount.sh run on the host, the Compose override inside the CT.",
  },
  "nas-host": {
    label: "NAS as the Docker host",
    offered: ["host-mount"],
    introduction:
      "This NAS already mounted the share, so the bundle binds the folder the scan matched; there is no fstab line and no credentials file.",
  },
  "docker-desktop": {
    label: "Docker Desktop",
    offered: ["compose-volume"],
    introduction:
      "Docker Desktop mounts shares through its own settings; there is no /etc/fstab on this platform.",
  },
  windows: {
    label: "Windows",
    offered: ["compose-volume", "docker-run"],
    introduction:
      "There is no /etc/fstab for this platform; the Docker daemon mounts the share when it creates the volume.",
  },
};

/** What the offered styles are for an environment, in writing order. */
export function mountPlanOffered(environment: MountEnvironment): readonly MountStyle[] {
  return ENVIRONMENTS[environment]?.offered ?? [];
}
