/**
 * Which folders the picker offers, and which it hides until someone asks.
 *
 * This is a **UI default, not a permission**: a hidden folder is still reachable
 * by typing it, by turning "show system folders" on, and is always shown when it
 * is the value already configured. The list exists because the origin view
 * otherwise offers `/proc`, `/run/credentials/…` and `/boot/efi` next to a
 * media share, and a person picking a library root should not have to read the
 * kernel's mount table.
 *
 * The rule order matters and is the whole module:
 *
 * 1. **configured wins** — never hide where the library already lives, or the
 *    page would look like the setting had been cleared.
 * 2. **a share wins** — a mount with an SMB/NFS source is an origin whatever
 *    its path, because that is exactly the folder this feature is for.
 * 3. **kept wins over hidden** at equal depth, so `/mnt/...` is never hidden by
 *    a broader rule.
 * 4. everything else is browsable unless a hidden prefix covers it.
 *
 * Editing this file is the whole job of teaching the picker a new housekeeping
 * folder; nothing else needs to change, and the specs import the same constants
 * so a new entry cannot be added in one place and forgotten in the other.
 */

/**
 * Origins hidden by default. Every entry is an **absolute prefix**, matched at a
 * segment boundary so `/run` never hides `/runner`.
 *
 * `/data` is here on purpose: in the published container it holds the state
 * volume, and the mount-plan generator refuses a target under it for the same
 * reason — a library there sits beside the SQLite database.
 */
export const HIDDEN_ORIGIN_PREFIXES = [
  "/proc",
  "/sys",
  "/dev",
  "/run",
  "/boot",
  "/usr",
  "/bin",
  "/sbin",
  "/lib",
  "/lib32",
  "/lib64",
  "/etc",
  "/var",
  "/root",
  "/home",
  "/Users",
  "/opt",
  "/snap",
  "/tmp",
  "/data",
] as const;

/**
 * Prefixes that stay visible even when a hidden rule would also match.
 *
 * These are the shapes a homelab actually mounts media on: a Linux mount point,
 * a NAS volume, an Unraid user share.
 */
export const KEPT_ORIGIN_PREFIXES = ["/mnt", "/media", "/srv", "/volume"] as const;

/**
 * Directory names that are never a folder a person picks: filesystem repair
 * leftovers and the housekeeping directories NAS vendors create inside a share.
 *
 * A leading dot hides a name too (`.Trash-1000`, `.zfs`, `.snapshot`), which is
 * why only the visible spellings are listed here. The list is deliberately
 * exact rather than a substring rule: `@eaDir` is housekeeping, but a person
 * may legitimately have a movie called `System Volume Information 2`.
 */
export const NOISE_DIRECTORY_NAMES = [
  "lost+found",
  "@eaDir",
  "@Recently-Snapshot",
  "@tmp",
  "#recycle",
  "#snapshot",
  "$RECYCLE.BIN",
  "System Volume Information",
] as const;

import { isUnder } from "../fs/containment.js";

/** Case-folded because the Windows spellings arrive in any case. */
const NOISE_SET: ReadonlySet<string> = new Set(
  NOISE_DIRECTORY_NAMES.map((name) => name.toLowerCase()),
);

/** Whether a path lives under one of the hidden prefixes. */
export function isSystemPath(target: string): boolean {
  return HIDDEN_ORIGIN_PREFIXES.some((prefix) => isUnder(prefix, target));
}

function isKeptPath(target: string): boolean {
  return KEPT_ORIGIN_PREFIXES.some((prefix) => isUnder(prefix, target));
}

/** What the picker needs to know about a candidate origin; the roots listing has more. */
export interface OriginFacts {
  readonly path: string;
  /** Present when the mount is an SMB/NFS share, which is the strongest signal. */
  readonly share?: unknown;
  /** True when this is the value the setting already holds. */
  readonly configured?: boolean;
}

/**
 * Whether the origin list shows this folder by default.
 *
 * The order is the rule: configured, then a share, then "kept beats hidden",
 * and only then the hidden list. `showSystem` is the caller's escape hatch and is
 * applied outside this function so the decision reads in one place.
 */
export function isBrowsableOrigin(origin: OriginFacts): boolean {
  if (origin.configured === true) return true;
  if (origin.share !== undefined) return true;
  if (isKeptPath(origin.path)) return true;
  return !isSystemPath(origin.path);
}

/** Whether a directory name inside a folder is housekeeping rather than a choice. */
export function isNoiseEntry(name: string): boolean {
  if (name.length === 0 || name.startsWith(".")) return true;
  return NOISE_SET.has(name.toLowerCase());
}
