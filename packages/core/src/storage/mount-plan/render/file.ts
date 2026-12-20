import type { MountPlanFile } from "../types.js";

export function planFile(
  name: string,
  language: MountPlanFile["language"],
  mediaType: string,
  lines: readonly string[],
): MountPlanFile {
  return { name, mediaType, language, content: `${lines.join("\n")}\n` };
}
