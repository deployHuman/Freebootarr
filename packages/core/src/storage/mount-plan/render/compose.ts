import { generatedHeader, readOnlyMount } from "../context.js";
import type { PlanContext } from "../context.js";
import type { MountPlanFile, MountPlanInput } from "../types.js";
import { planFile } from "./file.js";

export function composeVolume(input: MountPlanInput, context: PlanContext): MountPlanFile {
  return planFile(context.overrideFile, "yaml", "text/yaml", [
    ...overrideHeader(context),
    "services:",
    `  ${context.service}:`,
    "    volumes:",
    `      - ${yamlValue(`${context.volumeName}:${input.containerPath}${readOnlyMount(input) ? ":ro" : ""}`)}`,
    "",
    "volumes:",
    `  ${context.volumeName}:`,
    "    driver: local",
    "    driver_opts:",
    `      type: ${context.shareType}`,
    `      o: ${yamlValue(context.volumeOptions)}`,
    `      device: ${yamlValue(context.device)}`,
  ]);
}

export function bindOverride(input: MountPlanInput, context: PlanContext): MountPlanFile {
  return planFile(context.overrideFile, "yaml", "text/yaml", [
    ...overrideHeader(context),
    "services:",
    `  ${context.service}:`,
    "    volumes:",
    "      - type: bind",
    `        source: ${yamlValue(input.style === "lxc-bind" ? input.containerPath : context.hostPath)}`,
    `        target: ${yamlValue(input.containerPath)}`,
    `        read_only: ${readOnlyMount(input)}`,
    "        bind:",
    "          create_host_path: false",
  ]);
}

function yamlValue(value: string): string {
  return JSON.stringify(value.replaceAll("$", () => "$$"));
}

function overrideHeader(context: PlanContext): readonly string[] {
  return [
    generatedHeader(context),
    `# This is an override: keep it beside your ${context.baseFile}, then: docker compose up -d`,
    `# The service key must match the one in your file; this plan writes "${context.service}".`,
  ];
}
