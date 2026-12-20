import type { PlanContext } from "../context.js";
import type { MountPlanFile, MountPlanInput } from "../types.js";
import { planFile } from "./file.js";

export function readme(
  input: MountPlanInput,
  context: PlanContext,
  steps: readonly string[],
  warnings: readonly string[],
): MountPlanFile {
  const lines = [
    `# ${context.environmentLabel}: mount ${context.device} at ${input.containerPath}`,
    "",
    context.introduction,
    "",
  ];
  steps.forEach((step, index) => {
    lines.push(`${index + 1}. ${step}`);
  });
  if (warnings.length > 0) {
    lines.push("", "## Warnings", "");
    warnings.forEach((warning) => {
      lines.push(`- ${warning}`);
    });
  }
  return planFile("README.md", "text", "text/markdown", lines);
}
