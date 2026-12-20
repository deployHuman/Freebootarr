import { PLAN } from "./constants.js";

/** A single-quoted shell word, including the one character a path may carry. */
export function shellValue(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** `a`, `a or b`, `a, b or c` — the house list spelling in a refusal sentence. */
export function list(values: readonly string[]): string {
  if (values.length === 0) {
    return "nothing";
  }
  if (values.length === 1) {
    return values[0] ?? "";
  }
  return `${values.slice(0, -1).join(", ")} or ${values[values.length - 1] ?? ""}`;
}

export function isId(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 65535;
}

export function modeOf(value: string | undefined, fallback: string): string {
  return value === undefined || value === "" ? fallback : value;
}

/** The last non-empty segment of a path, for a default host path and a name hint. */
export function lastSegment(path: string): string {
  const segments = path.split("/").filter((segment) => segment !== "");
  return segments[segments.length - 1] ?? "share";
}

/** The override name Compose auto-loads for the base file the person has (4.2). */
export function overrideFileName(baseFile: string): string {
  return baseFile.startsWith("docker-compose") ? PLAN.legacyOverrideFile : PLAN.overrideFile;
}
