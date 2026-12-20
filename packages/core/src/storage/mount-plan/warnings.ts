import { bindOnly, createsHostMount, readOnlyMount } from "./context.js";
import type { MountPlanIds, MountPlanInput } from "./types.js";

export function planWarnings(input: MountPlanInput, hostIds: MountPlanIds): string[] {
  const warnings: string[] = [];

  if (input.environment === "docker-desktop" || input.runtime?.dockerDesktop === true) {
    warnings.push(
      "Docker Desktop is a desktop trial, not a long-running library server. Its File-sharing list exposes every added host folder to containers that can mount it; share only the folder you need, enable writes only for managed folders, and move to a Linux host or NAS for a permanent deployment.",
    );
  }

  if (input.environment === "nas-host") {
    warnings.push(
      "The NAS already mounted this share with its own account and permissions, so there is no fstab line and no credentials file: the bind is the whole mount.",
    );
  } else if (input.environment === "docker-desktop") {
    warnings.push(
      "Connect to the share on the host first; Docker Desktop file sharing only exposes the mounted folder.",
    );
  } else if (input.environment === "windows") {
    warnings.push(
      "There is no /etc/fstab for this platform, so the bundle has none; the Docker daemon mounts the share when it creates the volume.",
    );
  }

  if (input.style === "compose-volume" && input.environment !== "docker-desktop") {
    warnings.push(
      "A dead NAS blocks the container: a Compose volume has no nofail or x-systemd.automount, so the container waits and names the address it could not reach.",
    );
  } else if (input.style === "docker-run") {
    warnings.push(
      "A dead NAS blocks the container: a Docker local volume has no nofail, so the container waits until the share answers.",
    );
  } else if (input.style === "host-mount" && createsHostMount(input)) {
    warnings.push(
      "nofail and x-systemd.automount keep a dead NAS from failing the boot, but the container still waits until the share answers.",
    );
  } else if (input.style === "lxc-bind" && createsHostMount(input)) {
    warnings.push(
      "nofail and x-systemd.automount keep a dead NAS from failing the boot of the PVE host, but the container still waits until the share answers.",
    );
  }

  if (readOnlyMount(input)) {
    warnings.push(
      "This read-only mount is suitable for scanning, adopting and previews. Freebootarr cannot import downloads into it, organise files, repair tags, or write metadata and artwork beside media.",
    );
  } else {
    warnings.push(
      "Read/write is requested, not verified. The NAS account or NFS export and the host folder must also allow writes. Check the actual mount from Freebootarr after applying the plan.",
    );
  }

  if (input.style === "compose-volume" && input.environment === "docker-desktop") {
    warnings.push(
      "If the shared folder is itself a network mount, Docker Desktop waits for it to answer before the container starts.",
    );
  }

  if (createsHostMount(input)) {
    if (input.share.protocol === "smb" && input.smb?.addressKind === "name") {
      warnings.push(
        "This fstab line names a hostname; /etc/fstab is read before DNS on many hosts, so if the mount fails at boot, use the IP the scan saw.",
      );
    }
    if (input.platform?.autofs !== true) {
      warnings.push(
        "x-systemd.automount is off in this plan, so a dead NAS costs the mount timeout at boot; nofail keeps the boot alive.",
      );
    }
  }

  if (!bindOnly(input) && input.share.protocol === "smb" && input.auth.kind === "guest") {
    warnings.push(
      "The mount requests guest access. Discovering a share without signing in does not prove guest mount or write access. Choose an SMB account and host mount if the NAS requires sign-in.",
    );
  }
  if (!bindOnly(input) && input.share.protocol === "nfs") {
    warnings.push(
      `NFS has no credential: the export must permit uid ${hostIds.uid}; only a write probe proves that it does.`,
    );
  }
  if (input.style === "lxc-bind" && input.lxc?.unprivileged === true) {
    warnings.push(
      `An unprivileged container maps container uid ${input.ids.uid} to host uid ${hostIds.uid}, so the share must grant ${hostIds.uid}, not ${input.ids.uid}.`,
    );
  }

  return warnings;
}
