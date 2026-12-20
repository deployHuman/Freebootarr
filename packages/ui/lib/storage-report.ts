import type { StorageMountCheckResponse } from "./types";

type Mode = NonNullable<StorageMountCheckResponse["mode"]>;
type Reason = "docker-read-only" | "host-read-only" | "unresolved";
interface HostResult {
  hostMode: Mode;
  bindMode: Mode;
  reason: Reason;
}

export const MAX_STORAGE_REPORT_CHARS = 8192;
const REPORT_PREFIX = "Guide report:";

function isMode(value: unknown): value is Mode {
  return value === "rw" || value === "ro" || value === "unknown";
}

export function readStorageHostResult(
  text: string, current: Pick<StorageMountCheckResponse, "path" | "mode">,
): HostResult | string {
  if (text.length > MAX_STORAGE_REPORT_CHARS) return "Paste just the JSON from the Guide report line, not a long terminal transcript.";
  const reports = text.split(/\r?\n/u).map((line) => line.trimStart()).filter((line) => line.startsWith(REPORT_PREFIX));
  if (reports.length > 1) return "Paste one host diagnostic result at a time.";
  const trimmed = text.trim();
  const json = reports[0]?.slice(REPORT_PREFIX.length) ?? (trimmed.startsWith("{") ? trimmed : undefined);
  if (json === undefined) {
    if (/permission denied/iu.test(text) && text.includes("docker.sock")) {
      return "This check could not reach Docker. Use the sudo copy option if you already have sudo access, or ask the Docker host administrator.";
    }
    if (/no configuration file provided/iu.test(text)) {
      return "Compose did not find its configuration file. Use the Docker host diagnostic below; it works without a Compose file.";
    }
    return "No Freebootarr guide report found. Paste the diagnostic output or just the JSON from its Guide report line.";
  }
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return "The guide report is not valid JSON. Copy the complete JSON or the full diagnostic output and try again.";
  }
  if (typeof value !== "object" || value === null || !("version" in value)) {
    return "This is not a supported Freebootarr guide report. Run the host diagnostic shown below.";
  }
  if (value.version === 1) return "This older report did not verify the backing filesystem. Run the updated host diagnostic below.";
  if (value.version !== 2 || !("path" in value) || !("mode" in value) ||
      !("hostMode" in value) || !isMode(value.hostMode) ||
      !("bindMode" in value) || !isMode(value.bindMode) ||
      !("reason" in value) || (value.reason !== "docker-read-only" && value.reason !== "host-read-only" && value.reason !== "unresolved")) {
    return "This is not a supported Freebootarr guide report. Run the host diagnostic shown below.";
  }
  if (value.path !== current.path) return "This report is for a different folder. Run the check for the folder you are fixing.";
  if (value.mode !== current.mode) return "This report does not match the current mount mode. Run both checks again.";
  return { hostMode: value.hostMode, bindMode: value.bindMode, reason: value.reason };
}
