import { createHash } from "node:crypto";
import { PLAN } from "./constants.js";
import { ENVIRONMENTS } from "./environments.js";
import type { EnvironmentRule } from "./environments.js";
import {
  cifsVolumeOptions,
  fstabOptions,
  hostSideIds,
  nfsVolumeOptions,
  resolveHostPath,
  shareDevice,
} from "./context.js";
import type { PlanContext } from "./context.js";
import { planFiles } from "./files.js";
import { list, overrideFileName } from "./helpers.js";
import { planSteps } from "./steps.js";
import type { MountPlan, MountPlanInput } from "./types.js";
import { refused, refuse, validate } from "./validation.js";
import { planWarnings } from "./warnings.js";

/**
 * The plan for one environment/style pair, its files, the steps a person
 * follows and the refusals that stop it. Pure: no I/O and no clock.
 *
 * The environment is looked up rather than assumed: a route parses it from a
 * query string, and an unknown one is a refusal naming the known ones, not a
 * thrown TypeError.
 */
export function mountPlan(input: MountPlanInput): MountPlan {
  const rule: EnvironmentRule | undefined = ENVIRONMENTS[input.environment];
  if (rule === undefined) {
    const known = list(Object.keys(ENVIRONMENTS));
    return refused(input, [
      refuse(
        "environment",
        `"${input.environment}" is not an environment this plan knows; the known ones are ${known}.`,
        `Use one of ${known}.`,
      ),
    ]);
  }

  const offered = rule.offered;
  if (!offered.includes(input.style)) {
    return refused(input, [
      refuse(
        "style",
        `${rule.label} does not offer the ${input.style} mount style; it offers ${list(offered)}.`,
        `Use ${offered[0] ?? "one of the offered styles"}.`,
      ),
    ]);
  }

  const hostPath = resolveHostPath(input);
  const refusals = validate(input, hostPath);
  if (refusals.length > 0 || hostPath === null) {
    return refused(input, refusals);
  }

  const compose = input.compose ?? { service: "", baseFile: PLAN.baseFile, volumeName: "" };
  const baseFile = compose.baseFile.trim() === "" ? PLAN.baseFile : compose.baseFile.trim();
  const hostIds = hostSideIds(input);
  const credentialsPath = `${PLAN.credentialsDir}/smb-${createHash("sha256")
    .update(JSON.stringify([input.host, input.share.name, hostPath])).digest("hex").slice(0, 12)}`;
  const context: PlanContext = {
    device: shareDevice(input),
    shareType: input.share.protocol === "smb" ? "cifs" : "nfs",
    hostPath,
    volumeOptions: input.share.protocol === "smb" ? cifsVolumeOptions(input) : nfsVolumeOptions(input),
    credentialsPath,
    fstabOptions: fstabOptions(input, hostIds, credentialsPath),
    baseFile,
    overrideFile: overrideFileName(baseFile),
    service: compose.service.trim(),
    volumeName: compose.volumeName.trim(),
    environmentLabel: rule.label,
    introduction: rule.introduction,
    lxcId: input.lxc?.id.trim() ?? "",
    lxcUnprivileged: input.lxc?.unprivileged === true,
  };

  const steps = planSteps(input, context, hostIds);
  const warnings = planWarnings(input, hostIds);
  const files = planFiles(input, context, hostIds, steps, warnings);
  return { environment: input.environment, style: input.style, files, steps, warnings, refusals: [] };
}
