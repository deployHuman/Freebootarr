/**
 * Device views and mount state: the row a read returns, derived on read from
 * this process's own mount table, plus the inventory and access checks behind
 * the two mount routes.
 */

import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { posix } from "node:path";

import {
  type FsRootCandidate,
  type MountEntry,
  MEDIA_TYPES,
  createMountAccessCheck,
  mountOf,
  parseShareSource,
  readMountTable,
  storagePurposeHint,
  visibleMountMode,
  type StorageDeviceRecord,
  type StoragePurpose,
  type StorageShare,
} from "@freebootarr/core";
import { HttpError, isRecord } from "../http.js";
import type { SetupState } from "../setup.js";
import type { StorageDeps, StorageDeviceView, StorageMountState } from "./types.js";

/** The path a plan was saved for, as this process would see it, or null. */
export function plannedPathOf(device: StorageDeviceRecord): string | null {
  const path = device.mount?.containerPath.trim() ?? "";
  return path.length === 0 ? null : path;
}

/**
 * `mounted` when the plan's container path is present and durable —
 * a volume a person added, not the container's writable layer. A child of a
 * mount counts: `/downloads/complete` beside `/downloads/incomplete` lives on
 * its parent's volume and survives with it.
 */
function mountStateOf(
  device: StorageDeviceRecord,
  roots: readonly FsRootCandidate[],
): StorageMountState {
  const path = plannedPathOf(device);
  if (path === null) return "unknown";
  const found = roots.find((candidate) => candidate.path === path);
  if (found === undefined || found.ephemeral) return "missing";
  return "mounted";
}

type FolderUse = StoragePurpose | "library";

export function shareNameMatches(
  mounted: Pick<StorageShare, "protocol" | "name">,
  share: StorageShare,
): boolean {
  if (mounted.protocol !== share.protocol) return false;
  return mounted.protocol === "smb"
    ? mounted.name.toLowerCase() === share.name.toLowerCase()
    : mounted.name.replace(/\/+$/, "") === share.name.replace(/\/+$/, "");
}

export function storageInventory(
  entries: readonly MountEntry[],
  devices: readonly StorageDeviceRecord[],
  configured: ReturnType<SetupState["roots"]> | undefined,
) {
  // The upper mount can also be a local bind, so use all targets when finding
  // where a configured folder lives, not just the NAS targets we display.
  const byTarget = new Map(entries.map((entry) => [entry.target, entry]));
  const targets = [...byTarget.keys()].sort();
  const uses = new Map<string, FolderUse[]>();
  const addUse = (use: FolderUse, folder: string | undefined) => {
    const path = folder?.trim();
    if (path === undefined || !path.startsWith("/")) return;
    const target = mountOf(path, targets);
    const roles = uses.get(target) ?? [];
    roles.push(use);
    uses.set(target, roles);
  };
  addUse("download", configured?.downloadRoot);
  if (configured?.mediaRoots === undefined) addUse("library", configured?.libraryRoot);
  else for (const type of MEDIA_TYPES) addUse(type, configured.mediaRoots[type]);
  const hosts = devices.map((device) => ({
    device,
    names: new Set([device.host, ...device.addresses].map(normalizeHost)),
  }));
  return targets.flatMap((path) => {
    const entry = byTarget.get(path);
    if (entry === undefined) return [];
    const share = parseShareSource(entry.source, entry.fstype);
    if (share === null) return [];
    const usedBy = uses.get(path) ?? [];
    const suggestedPurpose = usedBy.length === 0 ? storagePurposeHint(share, path)?.purpose : undefined;
    return [{
      path,
      source: entry.source,
      share,
      mode: visibleMountMode(entry),
      usedBy,
      ...(suggestedPurpose === undefined ? {} : { suggestedPurpose }),
      matches: hosts.flatMap(({ device, names }) => names.has(normalizeHost(share.host))
        ? device.shares.filter((listed) => shareNameMatches(share, listed)).map((listed) => ({
          deviceId: device.id,
          protocol: listed.protocol,
          name: listed.name,
        }))
        : []),
    }];
  });
}

function normalizeHost(host: string): string {
  return host.toLowerCase().replace(/\.$/, "");
}

export async function storageMountTable(deps: StorageDeps): Promise<readonly MountEntry[]> {
  try {
    return await (deps.mountTable ?? readMountTable)();
  } catch (error) {
    if (isRecord(error) && typeof error.code === "string") {
      throw new HttpError(503, "Freebootarr could not read its mount table.", { code: error.code });
    }
    throw error;
  }
}

export const checkMountAccess = createMountAccessCheck();

export function dockerContainerHint(): string | undefined {
  const name = hostname();
  // Docker's default hostname is its short ID. A custom hostname does not
  // necessarily identify a container on the host, so do not guess a name.
  return /^[0-9a-f]{12}$/u.test(name) && existsSync("/.dockerenv") ? name : undefined;
}

export function checkPath(url: URL): string {
  const raw = url.searchParams.get("path");
  if (raw === null || !raw.startsWith("/") || raw.includes("\0") ||
    /[\r\n\t]/u.test(raw) || raw.split("/").includes("..")) {
    throw new HttpError(400, "Provide an absolute Freebootarr mount path without line breaks or '..'.", { field: "path" });
  }
  const path = posix.normalize(raw).replace(/\/+$/, "");
  if (path === "") throw new HttpError(400, "Provide a mount path other than the filesystem root.", { field: "path" });
  return path;
}

/** One listing for the whole answer; the filesystem is read once, not per row. */
export async function deviceViews(
  devices: readonly StorageDeviceRecord[],
  mounts: () => Promise<readonly FsRootCandidate[]>,
): Promise<StorageDeviceView[]> {
  const planned = devices.some((device) => plannedPathOf(device) !== null);
  const roots = planned ? await mounts() : [];
  return devices.map((device) => ({ ...device, mountState: mountStateOf(device, roots) }));
}

export async function deviceView(
  device: StorageDeviceRecord,
  mounts: () => Promise<readonly FsRootCandidate[]>,
): Promise<StorageDeviceView> {
  const roots = plannedPathOf(device) === null ? [] : await mounts();
  return { ...device, mountState: mountStateOf(device, roots) };
}
