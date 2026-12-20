import { PLAN } from "./constants.js";
import { bindOnly, createsHostMount } from "./context.js";
import type { PlanContext } from "./context.js";
import { shellValue } from "./helpers.js";
import type { MountPlanIds, MountPlanInput } from "./types.js";

export function planSteps(
  input: MountPlanInput,
  context: PlanContext,
  hostIds: MountPlanIds,
): readonly string[] {
  const recheck = "In Freebootarr, open Storage and select Recheck mounts. Use Setup → Folders to assign the path once it is visible.";
  const compose = `Save ${context.overrideFile} beside your Compose file. With ${context.baseFile}, run docker compose config -q and docker compose up -d. For a differently named base file, pass both files with -f (base first) to each command. A restart alone does not apply changed bind or volume settings.`;
  const localMount = createsHostMount(input) ? hostMountSteps(input, context) : [];
  switch (input.style) {
    case "compose-volume":
      return input.environment === "docker-desktop"
        ? [
            `Settings → Resources → File sharing: add the parent folder of ${context.hostPath}. Connect to the share in your host OS first, using a NAS account there if needed. File sharing exposes the folder to Docker; it does not sign in to the NAS.`,
            "From the Compose directory, run sh ./check-mount.sh. Pass your Compose file as the first argument if it is not the default. This checks readability, not writes.",
            compose,
            recheck,
          ]
        : [
            compose,
            recheck,
          ];
    case "host-mount":
      return [
        ...localMount,
        ...(bindOnly(input) ? [`On the Docker host, confirm the share is already mounted and ${context.hostPath} is the folder you intend to expose. This plan only binds it; it does not change the host's account or permissions.`] : []),
        "From the Compose directory on the Docker host, run sh ./check-mount.sh. Pass your Compose file as the first argument if it is not the default.",
        compose,
        recheck,
      ];
    case "docker-run":
      return [
        "Run sh ./docker-run.sh on the Docker host, then copy its -v argument into your docker run command.",
        "Recreate the container so it picks up the new volume.",
        recheck,
      ];
    case "lxc-bind":
      return [
        ...localMount,
        ...(bindOnly(input) ? [`On the Proxmox host, confirm the share is already mounted and ${context.hostPath} is the folder to expose.`] : []),
        `On the Proxmox host, review the mount points in pct config ${context.lxcId}, then run sh ./lxc-mount.sh with an unused mount point.`,
        `Confirm the CT sees it: pct exec ${context.lxcId} -- ls -la ${shellValue(input.containerPath)}. The mount must allow access for the mapped host UID ${hostIds.uid}.`,
        "Inside the CT, run sh ./check-mount.sh, passing your Compose file if it is not the default.",
        `Inside the CT: ${compose}`,
        recheck,
      ];
  }
}

function hostMountSteps(input: MountPlanInput, context: PlanContext): string[] {
  const host = input.style === "lxc-bind" ? "Proxmox host" : "Docker host";
  const client = input.share.protocol === "smb" ? "the SMB client (cifs-utils on Debian/Ubuntu)" : "the NFS client (nfs-common on Debian/Ubuntu)";
  const steps = [`On the ${host}, install ${client} if it is not already available.`];
  if (input.auth.kind === "account") {
    steps.push(`On the ${host}, run sudo install -d -m 0700 ${PLAN.credentialsDir}, then sudoedit ${context.credentialsPath}. Copy the values from ${PLAN.credentialsFile}, replacing REPLACE_ME with the NAS account password. Run sudo chmod 0600 ${context.credentialsPath}. Keep the completed file on this host, not in Compose, Freebootarr, or git.`);
  }
  const target = shellValue(context.hostPath);
  steps.push(`On the ${host}, run sudo mkdir -p -- ${target}. Add the line from fstab.example to /etc/fstab (replace any entry for the same path instead of adding a duplicate). Run sudo systemctl daemon-reload on systemd, then sudo mount -- ${target} and findmnt -M ${target} before starting Freebootarr.`);
  return steps;
}
