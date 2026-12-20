import { generatedHeader, type PlanContext } from "../context.js";
import type { MountPlanFile, MountPlanIds, MountPlanInput } from "../types.js";
import { planFile } from "./file.js";

/**
 * fstab splits on whitespace, so a path with a space must use the kernel's own
 * `\040` spelling — the one `decodeMountField` reads back.
 */
function fstabField(value: string): string {
  return value.replaceAll("\\", "\\134").replaceAll(" ", "\\040").replaceAll("\t", "\\011");
}

export function fstabExample(
  input: MountPlanInput,
  context: PlanContext,
  hostIds: MountPlanIds,
): MountPlanFile {
  const comments = [
    generatedHeader(context),
    `# Add this line to /etc/fstab, then mount ${context.hostPath} on the host.`,
    input.auth.kind === "account"
      ? `# Credentials live in a file, never on this line: ${context.credentialsPath}.`
      : input.auth.kind === "guest"
        ? "# The share answers as guest; this line names no credentials file."
        : `# NFS has no credential; the export must permit uid ${hostIds.uid}.`,
  ];
  if (input.environment === "proxmox-lxc") {
    comments.push(
      "# Run on the Proxmox HOST: the container binds this mount, it does not make it.",
    );
    if (input.lxc?.unprivileged === true) {
      comments.push(
        `# Unprivileged CT: container uid ${input.ids.uid} maps to host uid ${hostIds.uid}, so the`,
        `# share must grant ${hostIds.uid}; the uid= and gid= below are the host-side numbers.`,
      );
    } else {
      comments.push(
        "# Privileged CT: no idmap offset, so the share may grant the container's own uid.",
      );
    }
  }
  return planFile("fstab.example", "conf", "text/plain", [
    ...comments,
    `${fstabField(context.device)} ${fstabField(context.hostPath)} ${context.shareType} ${context.fstabOptions} 0 0`,
  ]);
}
