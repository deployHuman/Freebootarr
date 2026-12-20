import { generatedHeader, readOnlyMount } from "../context.js";
import type { PlanContext } from "../context.js";
import { shellValue } from "../helpers.js";
import type { MountPlanFile, MountPlanInput } from "../types.js";
import { planFile } from "./file.js";

export function dockerRunScript(input: MountPlanInput, context: PlanContext): MountPlanFile {
  return planFile("docker-run.sh", "sh", "text/x-shellscript", [
    "#!/bin/sh",
    generatedHeader(context),
    "# Run on the Docker host. There is no Compose file to override, so this creates",
    "# the volume the container will use.",
    "docker volume create --driver local \\",
    `  --opt type=${context.shareType} --opt device=${shellValue(context.device)} \\`,
    `  --opt o=${shellValue(context.volumeOptions)} \\`,
    `  ${context.volumeName}`,
    "# then add to your run command:",
    `#   -v ${shellValue(`${context.volumeName}:${input.containerPath}${readOnlyMount(input) ? ":ro" : ""}`)}`,
  ]);
}
