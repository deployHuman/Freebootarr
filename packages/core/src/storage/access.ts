import { constants } from "node:fs";
import { access as fsAccess } from "node:fs/promises";
import { FS_TIMED_OUT, withFsDeadline } from "../fs/deadline.js";
import { visibleMountMode, type VisibleMountMode } from "./mounts.js";
import type { MountEntry } from "./types.js";

export interface MountPermission {
  readonly status: "allowed" | "denied" | "read-only" | "unavailable" | "timed-out";
  readonly code?: string;
}

export interface MountAccess {
  readonly read: MountPermission;
  readonly write: MountPermission;
}

export interface VisibleMountAccess {
  readonly mode: VisibleMountMode | null;
  readonly access: MountAccess | null;
}

export async function checkVisibleMountAccess(
  entries: readonly MountEntry[], path: string, timeoutMs: number, check: ReturnType<typeof createMountAccessCheck>,
): Promise<VisibleMountAccess> {
  // An ordinary directory left behind by a missing bind must not pass.
  const entry = entries.findLast((mount) => mount.target === path);
  if (entry === undefined) return { mode: null, access: null };
  const mode = visibleMountMode(entry);
  return { mode, access: await check(path, mode, timeoutMs) };
}

type CheckPermission = (path: string, mask: number) => Promise<void>;

/** Repeated checks of a stalled mount share its pending syscalls instead of queuing more. */
export function createMountAccessCheck(access: CheckPermission = fsAccess) {
  const pending = new Map<string, Promise<MountPermission>>();

  async function check(path: string, mask: number, timeoutMs: number): Promise<MountPermission> {
    const key = JSON.stringify([path, mask]);
    let task = pending.get(key);
    if (task === undefined) {
      task = checkPermission(access, path, mask).finally(() => pending.delete(key));
      pending.set(key, task);
    }
    const result = await withFsDeadline(task, timeoutMs);
    return result === FS_TIMED_OUT ? { status: "timed-out" } : result;
  }

  return async (path: string, mode: VisibleMountMode, timeoutMs: number): Promise<MountAccess> => {
    const [read, write] = await Promise.all([
      check(path, constants.R_OK | constants.X_OK, timeoutMs),
      mode === "ro" ? { status: "read-only" } as const
        : check(path, constants.W_OK | constants.X_OK, timeoutMs),
    ]);
    return { read, write };
  };
}

async function checkPermission(
  access: CheckPermission,
  path: string,
  mask: number,
): Promise<MountPermission> {
  try {
    await access(path, mask);
    return { status: "allowed" };
  } catch (error) {
    if (typeof error !== "object" || error === null || !("code" in error) || typeof error.code !== "string") {
      throw error;
    }
    const code = error.code;
    if (code === "EROFS") return { status: "read-only", code };
    if (code === "EACCES" || code === "EPERM") return { status: "denied", code };
    return { status: "unavailable", code };
  }
}
