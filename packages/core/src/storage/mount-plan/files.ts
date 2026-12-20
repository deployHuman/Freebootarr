import { createsHostMount } from "./context.js";
import type { PlanContext } from "./context.js";
import { bindOverride, composeVolume } from "./render/compose.js";
import { checkMountScript } from "./render/check-mount.js";
import { credentialsExample } from "./render/credentials.js";
import { dockerRunScript } from "./render/docker-run.js";
import { fstabExample } from "./render/fstab.js";
import { lxcMountScript } from "./render/lxc.js";
import { readme } from "./render/readme.js";
import type { MountPlanFile, MountPlanIds, MountPlanInput } from "./types.js";

export function planFiles(
  input: MountPlanInput,
  context: PlanContext,
  hostIds: MountPlanIds,
  steps: readonly string[],
  warnings: readonly string[],
): MountPlanFile[] {
  const files: MountPlanFile[] = [];

  switch (input.style) {
    case "compose-volume": {
      if (input.environment === "docker-desktop") {
        files.push(bindOverride(input, context));
        files.push(checkMountScript(input, context, context.hostPath, false));
      } else {
        files.push(composeVolume(input, context));
      }
      break;
    }
    case "host-mount": {
      if (createsHostMount(input)) {
        files.push(fstabExample(input, context, hostIds));
      }
      files.push(bindOverride(input, context));
      files.push(
        checkMountScript(input, context, context.hostPath, createsHostMount(input)),
      );
      break;
    }
    case "docker-run": {
      files.push(dockerRunScript(input, context));
      break;
    }
    case "lxc-bind": {
      if (createsHostMount(input)) files.push(fstabExample(input, context, hostIds));
      files.push(lxcMountScript(input, context, hostIds));
      files.push(bindOverride(input, context));
      // Inside the CT the share is at containerPath, not at the PVE host path.
      files.push(checkMountScript(input, context, input.containerPath, false));
      break;
    }
  }

  if (createsHostMount(input) && input.auth.kind === "account") files.push(credentialsExample(input.auth));
  files.push(readme(input, context, steps, warnings));
  return files;
}
