import { posix } from "node:path";
import { isUnder } from "../../fs/containment.js";
import { PLAN } from "./constants.js";
import { createsHostMount, isBind, isSingleLine } from "./context.js";
import { isId, lastSegment, list } from "./helpers.js";
import type { MountPlan, MountPlanInput, MountPlanRefusal } from "./types.js";

export function refuse(field: string, reason: string, suggestion?: string): MountPlanRefusal {
  return suggestion === undefined ? { field, reason } : { field, reason, suggestion };
}

export function refused(input: MountPlanInput, refusals: readonly MountPlanRefusal[]): MountPlan {
  return {
    environment: input.environment,
    style: input.style,
    files: [],
    steps: [],
    warnings: [],
    refusals,
  };
}

/**
 * The refusals of plan 4.4, in a fixed order so two runs report the same first
 * sentence. A refusal is a sentence plus the closest valid value, never a
 * silent adjustment.
 */
export function validate(input: MountPlanInput, hostPath: string | null): MountPlanRefusal[] {
  const refusals: MountPlanRefusal[] = [];
  const add = (refusal: MountPlanRefusal): void => {
    refusals.push(refusal);
  };

  const writesOverride = input.style !== "docker-run";
  const usesNamedVolume = !isBind(input);

  if (usesNamedVolume && input.existing === true) {
    add(refuse("style", "An existing host folder needs a bind, not a Docker-managed network volume.",
      "Use Host mount and bind, or select Docker Desktop if that is where Docker runs."));
  }
  if (usesNamedVolume && input.auth.kind === "account") {
    add(refuse("auth", "Docker's local volume driver cannot open an SMB credentials file.",
      "Use Host mount and bind (or Proxmox LXC bind). Mount on the host with the account and bind the folder into Freebootarr."));
  }
  if (input.readOnly === true && input.mode === "rw") {
    add(refuse("mode", "This share is reported read-only by the NAS.",
      "For a managed library, grant write access on the NAS and refresh the share list. Choose read-only for scanning and browsing."));
  }

  if (input.compose === undefined) {
    add(
      refuse(
        "compose",
        `The ${input.style} plan needs ${list([
          ...(writesOverride ? ["the service key and base file the override targets"] : []),
          ...(usesNamedVolume ? ["the volume name to create"] : []),
        ])}; both live in the compose block.`,
        'Pass compose: { service: "api", baseFile: "compose.yaml", volumeName: "freebootarr-media" }.',
      ),
    );
  } else {
    if (writesOverride && input.compose.service.trim() === "") {
      add(
        refuse(
          "compose.service",
          "The override's service key is empty; Compose merges by key, so an empty one defines nothing.",
          'Use "api", the key this plan writes by default.',
        ),
      );
    }
    if (usesNamedVolume && input.compose.volumeName.trim() === "") {
      add(
        refuse(
          "compose.volumeName",
          "The named volume is empty; Compose would not create it and the container would wait forever.",
          `Name it after the library, for example freebootarr-${lastSegment(input.containerPath)}.`,
        ),
      );
    }
  }

  const containerPath = input.containerPath;
  if (!containerPath.startsWith("/")) {
    add(refuse("containerPath", "The container path is not absolute; a mount target must start with /.",
      `Use /${containerPath}.`));
  } else if (!isSingleLine(containerPath) || /[:,]/u.test(containerPath)) {
    add(
      refuse(
        "containerPath",
        "The container path cannot contain a colon, comma, or line break.",
        "Use an absolute path such as /media/movies.",
      ),
    );
  } else if (posix.normalize(containerPath) === "/") {
    add(
      refuse(
        "containerPath",
        "The container path / is the container's root; a mount there replaces the image's own filesystem.",
        "Use a subdirectory such as /media/movie.",
      ),
    );
  } else if (containerPath.split("/").includes("..")) {
    add(
      refuse(
        "containerPath",
        `The container path "${containerPath}" contains a ".." segment, which can resolve under /data or another root.`,
        "Use a normalised absolute path without .. segments.",
      ),
    );
  }

  const forbidden = input.forbiddenTargets ?? PLAN.forbiddenTargets;
  // `(root, candidate)`: the shared signature, which is the opposite order from
  // the local helper this file used to carry.
  const forbiddenHit = forbidden.find((target) => isUnder(target, containerPath));
  if (forbiddenHit !== undefined) {
    add(
      refuse(
        "containerPath",
        `The container path ${containerPath} is at or under ${forbiddenHit}, the state volume; a mount there would hide the database.`,
        "Choose a target outside the state volume, such as /media/movie.",
      ),
    );
  }

  const configuredHit = (input.configuredRoots ?? []).find((root) =>
    isUnder(root, containerPath) || isUnder(containerPath, root));
  if (configuredHit !== undefined) {
    add(
      refuse(
        "containerPath",
        `The container path ${containerPath} overlaps the configured library or download root ${configuredHit}. Mounting there could hide existing files.`,
        "Pick another path. To change access on an existing mount, update its host mount or container bind instead.",
      ),
    );
  }

  if (!isId(input.ids.uid)) {
    add(
      refuse(
        "ids.uid",
        `uid ${input.ids.uid} is not an integer between 0 and 65535.`,
        "Use the app's uid, usually 1000.",
      ),
    );
  }
  if (!isId(input.ids.gid)) {
    add(
      refuse(
        "ids.gid",
        `gid ${input.ids.gid} is not an integer between 0 and 65535.`,
        "Use the app's gid, usually 1000.",
      ),
    );
  }

  if (input.share.protocol === "nfs" && input.auth.kind !== "nfs") {
    add(
      refuse(
        "auth",
        `The share is NFS, which has no credential; ${input.auth.kind} auth cannot be carried by an NFS mount.`,
        "Use auth kind nfs.",
      ),
    );
  }
  if (input.share.protocol === "smb" && input.auth.kind === "nfs") {
    add(
      refuse(
        "auth",
        "The share is SMB and needs guest or account auth; NFS auth names no user and no export.",
        "Use guest when the share answered the anonymous list, otherwise account.",
      ),
    );
  }

  if (input.share.protocol === "smb" && input.share.name.includes(",")) {
    add(
      refuse(
        "share.name",
        `The share name "${input.share.name}" contains a comma, which the device: field's comma-separated mount options cannot carry unescaped.`,
        "Use a share name without a comma.",
      ),
    );
  }

  const sharePath = input.share.path ?? input.share.name;
  if (!isSingleLine(sharePath) || !isSingleLine(input.share.name) ||
    (input.share.protocol === "smb" && (!input.share.name.trim() || /[/\\]/u.test(input.share.name))) ||
    (input.share.protocol === "nfs" && (!sharePath.startsWith("/") || sharePath.split("/").includes("..")))) {
    add(refuse("share", "Enter an SMB share name or an absolute NFS export path, not a full network address."));
  }

  if (createsHostMount(input) && input.auth.kind === "account") {
    if (input.auth.username.trim() === "" || !isSingleLine(input.auth.username)) {
      add(refuse("username", "Enter the NAS account username on one line."));
    }
    if (input.auth.domain !== undefined && !isSingleLine(input.auth.domain)) {
      add(refuse("domain", "Enter the SMB domain on one line."));
    }
  }

  if (hostPath === null) {
    add(refuse("hostPath", "Enter the existing folder's full path on the machine that runs the mount.",
      input.environment === "docker-desktop"
        ? "Use the folder you added in Docker Desktop's file sharing settings."
        : "For example, /mnt/nas/movies or /volumeN/video."));
  } else if (isBind(input) && (
    (!hostPath.startsWith("/") &&
      !(input.environment === "docker-desktop" && /^[A-Za-z]:[/\\]/u.test(hostPath))) ||
    !isSingleLine(hostPath) || posix.normalize(hostPath) === "/" || hostPath.split("/").includes("..") ||
    (input.style === "lxc-bind" && hostPath.includes(","))
  )) {
    add(refuse("hostPath", "Enter a valid absolute host folder path for this mount style."));
  }

  if (input.style === "lxc-bind") {
    if (input.lxc === undefined) {
      add(
        refuse(
          "lxc",
          "The lxc-bind style needs the container's id and whether it is unprivileged; both are written into pct set.",
          'Pass lxc: { id: "101", unprivileged: true }.',
        ),
      );
    } else if (!/^\d+$/.test(input.lxc.id.trim())) {
      add(
        refuse(
          "lxc.id",
          `The container id "${input.lxc.id}" is not a number, so pct set cannot name the container.`,
          "Pass the CT number, for example 101.",
        ),
      );
    }
  }

  return refusals;
}
