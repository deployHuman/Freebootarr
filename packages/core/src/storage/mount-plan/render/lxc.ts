import { generatedHeader, readOnlyMount } from "../context.js";
import type { PlanContext } from "../context.js";
import { shellValue } from "../helpers.js";
import type { MountPlanFile, MountPlanIds, MountPlanInput } from "../types.js";
import { planFile } from "./file.js";

export function lxcMountScript(
  input: MountPlanInput,
  context: PlanContext,
  hostIds: MountPlanIds,
): MountPlanFile {
  const mountPoint = `${context.hostPath},mp=${input.containerPath}${readOnlyMount(input) ? ",ro=1" : ""}`;
  const lines = [
    "#!/bin/sh",
    generatedHeader(context),
    "# Run on the Proxmox HOST, not inside the container.",
    `if pct config ${context.lxcId} | grep -q '^mp0:'; then`,
    "  echo 'mp0 is already in use. Choose an unused mount point before proceeding.' >&2",
    "  exit 1",
    "fi",
    `pct set ${context.lxcId} -mp0 ${shellValue(mountPoint)}`,
  ];
  if (context.lxcUnprivileged) {
    lines.push(
      `# An unprivileged container (the default) maps container uid ${input.ids.uid} to host`,
      `# uid ${hostIds.uid}. The share must grant that host uid:`,
      `#   uid=${hostIds.uid},gid=${hostIds.gid} on the fstab line, not uid=${input.ids.uid}.`,
    );
  } else {
    lines.push(
      "# This container is privileged: there is no 100000 idmap offset, so the share",
      `# must grant the container's own uid ${input.ids.uid} and gid ${input.ids.gid}.`,
    );
  }
  return planFile("lxc-mount.sh", "sh", "text/x-shellscript", lines);
}
