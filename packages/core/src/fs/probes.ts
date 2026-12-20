/**
 * Filesystem reachability probes shared by the root report and the setup
 * folder picker. Internal to `core/fs` and its `setup` caller; not exported
 * through `fs/index.ts`.
 */

import fs from "node:fs/promises";

import { parseShareSource, readMountTable } from "../storage/mounts.js";
import type { MountEntry, ShareSource } from "../storage/types.js";
import { isUnder } from "./containment.js";

const PSEUDO_PREFIXES = ["/proc", "/sys", "/dev"];

export interface MountIdentity {
  readonly source?: string;
  readonly fstype?: string;
  readonly share?: ShareSource;
}

export async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await fs.stat(target)).isDirectory();
  } catch {
    return false;
  }
}

export async function canWrite(target: string): Promise<boolean> {
  try {
    await fs.access(target, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export function isPseudo(target: string): boolean {
  return PSEUDO_PREFIXES.some((prefix) => isUnder(prefix, target));
}

/** The usable lines of `/proc/mounts`, or an empty table where there is none. */
export async function readMountEntries(): Promise<MountEntry[]> {
  try {
    return (await readMountTable()).filter((entry) => !isPseudo(entry.target));
  } catch {
    // Not Linux, or no procfs: the root is the only honest answer.
    return [];
  }
}

export function identityOf(entry: MountEntry | undefined): MountIdentity {
  if (entry === undefined) return {};
  const share = parseShareSource(entry.source, entry.fstype);
  return {
    source: entry.source,
    fstype: entry.fstype,
    ...(share === null ? {} : { share }),
  };
}
