import { readFile } from "node:fs/promises";
import { checkVisibleMountAccess, createMountAccessCheck, type MountPermission, type VisibleMountAccess } from "./access.js";
import { decodeMountField, readMountTable, type VisibleMountMode } from "./mounts.js";

const BOOT_ID = "/proc/sys/kernel/random/boot_id";
export const STORAGE_REPORT_PREFIX = "Guide report: ";
const STORAGE_REPORT_VERSION = 2;

export function verifiedHostMode(
  host: { bootId: string; device: string; flags: string; localContainer?: boolean },
  local: { bootId: string; mountInfo: string; path: string },
): VisibleMountMode {
  // LXC can virtualize boot_id. An exact match for Docker's container ID in
  // its host PID's cgroup also proves the target container is local.
  const sameKernel = /^[\da-f-]{36}$/u.test(host.bootId) && host.bootId === local.bootId;
  if ((!sameKernel && host.localContainer !== true) || !/^\d+:\d+$/u.test(host.device)) return "unknown";
  const entry = local.mountInfo.split("\n").findLast((line) => {
    const target = line.split(" ", 5)[4];
    return target !== undefined && decodeMountField(target) === local.path;
  });
  if (entry?.split(" ", 3)[2] !== host.device) return "unknown";
  const flags = host.flags.split(",");
  return flags.includes("ro") ? "ro" : flags.includes("rw") ? "rw" : "unknown";
}

export function formatStorageAccessDiagnostic(
  path: string,
  result: VisibleMountAccess,
  host: { mode: VisibleMountMode; source: string; kind: string; dockerMode: VisibleMountMode },
): { output: string; passed: boolean } {
  const { mode, access } = result;
  const bindMode = host.kind === "bind" ? host.dockerMode : "unknown";
  const reason = host.mode === "ro" && mode === "ro" ? "host-read-only"
    : mode === "ro" && bindMode === "ro" && host.mode === "rw" ? "docker-read-only" : "unresolved";
  const passed = access?.read.status === "allowed" && access.write.status === "allowed";
  const label = (value: VisibleMountMode) => value === "rw" ? "Read/write (rw)" : value === "ro" ? "Read-only (ro)" : "Unknown";
  const permission = (value: MountPermission) => value.code === undefined ? value.status : `${value.status} (${value.code})`;
  const lines = [
    `Storage check: ${path}`,
    reason === "docker-read-only" ? "WRITE BLOCKED: Docker mounted this folder read-only."
      : mode === null ? "NO MOUNT: The folder is not mounted inside Freebootarr."
      : passed ? "ACCESS CHECK PASSED." : "ACCESS CHECK DID NOT PASS.",
    "",
    `Host mount   ${label(host.mode)}${host.source === "" ? "" : `  ${host.source}`}`,
    `Docker ${host.kind === "bind" ? "bind " : "mount"}  ${host.kind === "" ? "No exact mount entry" : label(host.dockerMode)}`,
    `Freebootarr  ${access === null ? "Not checked" : `Read: ${permission(access.read)}; Write: ${permission(access.write)}`}`,
  ];
  if (reason === "docker-read-only") lines.push("", "To enable writes, set this bind to read/write in your deployment, recreate Freebootarr, then recheck.");
  if (reason === "host-read-only") lines.push("", "For a managed library, make the host mount writable first.");
  if (host.kind === "bind" && host.mode === "unknown") {
    lines.push("", "Could not verify the same backing filesystem on the Docker host. Check the host mount before changing the bind.");
  }
  lines.push("", "No write was attempted.",
    `${STORAGE_REPORT_PREFIX}${JSON.stringify({ version: STORAGE_REPORT_VERSION, path, hostMode: host.mode, bindMode, mode, reason })}`);
  return { output: `${lines.join("\n")}\n`, passed };
}

async function optionalProcFile(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error &&
        (error.code === "ENOENT" || error.code === "EACCES" || error.code === "EPERM")) return "";
    throw error;
  }
}

/** Entry point used by the generated host script inside the running app container. */
export async function runStorageAccessDiagnostic(args: readonly string[]): Promise<{ output: string; passed: boolean }> {
  const [path, timeout, kind, dockerMode, source, bootId, device, flags, localProof = "0"] = args;
  const timeoutMs = Number(timeout);
  if (path === undefined || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 ||
      kind === undefined || (dockerMode !== "ro" && dockerMode !== "rw" && dockerMode !== "unknown") ||
      source === undefined || bootId === undefined || device === undefined || flags === undefined ||
      (localProof !== "0" && localProof !== "1")) {
    throw new Error("Invalid storage diagnostic arguments.");
  }
  const result = await checkVisibleMountAccess(await readMountTable(), path, timeoutMs, createMountAccessCheck());
  const localContainer = localProof === "1";
  const hostMode = kind === "bind" && (bootId !== "" || localContainer) && device !== ""
    ? verifiedHostMode({ bootId, device, flags, localContainer }, {
      bootId: bootId === "" ? "" : (await optionalProcFile(BOOT_ID)).trim(),
      mountInfo: await optionalProcFile("/proc/self/mountinfo"),
      path,
    }) : "unknown";
  return formatStorageAccessDiagnostic(path, result, { mode: hostMode, source, kind, dockerMode });
}
