/**
 * What this process can actually reach, and whether it will survive a restart.
 *
 * The setup wizard used to ask for two paths as free text. That is the wrong
 * control for this question in a container, for three reasons a person cannot be
 * expected to hold in their head:
 *
 * 1. **A path inside the container is not a path on the host.** `/library` means
 *    nothing unless something is mounted there, and a person typing the host's
 *    `/mnt/disk/media` gets a directory that does not exist and cannot be
 *    created — or worse, one that *can*, silently, inside the writable layer.
 * 2. **Unmounted writes are ephemeral.** Docker's writable layer survives a
 *    restart but not a recreate, so a library built at a bare `/library` is one
 *    `docker compose up --build` away from being gone. That is a data-loss bug
 *    that looks like a bad import.
 * 3. **A network share is still just a directory** once it is mounted — so the
 *    permission question is answered by trying, not by guessing from a path.
 *
 * So the candidates are read from the kernel: mount targets (minus the pseudo
 * filesystems), each with one level of child directories, marked for whether a
 * write is permitted and whether the thing would outlive the container.
 *
 * **This is a report, not a policy.** Nothing here refuses anything; the setup
 * route decides what a candidate is worth, and the UI shows it.
 */

import fs from "node:fs/promises";
import path from "node:path";

import { isUnder } from "./containment.js";
import { canWrite, identityOf, isDirectory, isPseudo, readMountEntries } from "./probes.js";
import type { MountEntry, MountRoot } from "../storage/types.js";
import { messageOf } from "../errors.js";

export interface FsRootCandidate extends MountRoot {
  /**
   * One level of child directories that exist, so a leaf can be picked. A child
   * lives on its parent's mount, so it inherits the parent's `source`, `fstype`
   * and `share` instead of claiming an identity of its own.
   */
  readonly children: readonly string[];
}

/** Why a write probe failed, in the words a person can act on. */
export const WRITE_PROBE_FAILURES = [
  /** `EACCES`/`EPERM`: the server's user may not create a file here. */
  "denied",
  /** `EROFS`: the mount is read-only. */
  "read-only",
  /** `ENOSPC`: there is no room, which is not a permissions problem at all. */
  "no-space",
  /** The bytes did not read back as written — a broken export or a failing disk. */
  "read-back-mismatch",
  /** Anything else: unreachable, stale NFS handle, a mount that went away. */
  "unreachable",
] as const;
export type WriteProbeFailure = (typeof WRITE_PROBE_FAILURES)[number];

export interface WriteProbeResult {
  readonly ok: boolean;
  readonly reason?: WriteProbeFailure | undefined;
  readonly detail?: string | undefined;
}

export interface FsPathDescription {
  readonly exists: boolean;
  readonly directory: boolean;
  /**
   * Why `stat` failed, when it did — "EACCES", "ENOENT", "ENOTDIR".
   *
   * `exists: false` alone conflates three different situations, and the
   * difference is the entire content of a permission refusal: nothing is there
   * (ENOENT), something is there and this process may not look (EACCES), or a
   * parent is not a directory (ENOTDIR). Reporting the middle one as "does not
   * exist" tells a person to check their mount when the answer is their group.
   * Null when `stat` succeeded or the platform gave no code.
   */
  readonly statError: string | null;
  /** A library root only needs this to be scanned and adopted. */
  readonly readable: boolean;
  readonly writable: boolean;
  readonly mount: boolean;
  readonly ephemeral: boolean;
  /** The real write test, run only when asked: it touches the filesystem. */
  readonly probe?: WriteProbeResult | undefined;
  /**
   * The identity a permission refusal has to name. `ownerUid`, `ownerGid` and
   * `mode` are the path's; `serverUid` and `serverGid` are this process's, so a
   * person can compare the two instead of guessing why access was denied.
   * Null when the fact could not be read (a symlink race, an absent path).
   */
  readonly ownerUid: number | null;
  readonly ownerGid: number | null;
  /** The permission bits, as `stat` prints them: "0770". */
  readonly mode: string | null;
  readonly serverUid: number | null;
  readonly serverGid: number | null;
}

/** This process's uid/gid, or null on a platform that has neither. */
export function processIdentity(): { readonly uid: number | null; readonly gid: number | null } {
  return {
    uid: typeof process.getuid === "function" ? process.getuid() : null,
    gid: typeof process.getgid === "function" ? process.getgid() : null,
  };
}

/** The permission bits as `stat` prints them, so a sentence can quote them. */
export function modeBits(mode: number): string {
  return (mode & 0o777).toString(8).padStart(4, "0");
}

/** 32 bytes: long enough that a truncating export is visible, short enough to be free. */
const PROBE_BYTES = "freebootarr write probe 0123456789";

function failureReason(error: unknown): WriteProbeFailure {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code)
      : "";
  if (code === "EACCES" || code === "EPERM") return "denied";
  if (code === "EROFS") return "read-only";
  if (code === "ENOSPC" || code === "EDQUOT") return "no-space";
  return "unreachable";
}

/**
 * Create a file, read it back, and remove it — the only honest answer to "can
 * this server write here".
 *
 * `fs.access(W_OK)` is not that answer: it is advisory, it is wrong on some
 * network filesystems, and it says nothing about whether a *read-back* works. A
 * bind mount with root squashed, an SMB share mounted read-only, or a full disk
 * all pass a permission check and fail the first import — which is why a person
 * should learn it here, in the wizard, and not after a 300-file run.
 *
 * The one file it removes is the one it created, in the same call, by that exact
 * name. That is not a module gaining a delete: nothing else is ever a candidate,
 * the name is unique per call, and a probe that left its own litter behind would
 * be the worse habit.
 */
export async function probeWrite(directory: string): Promise<WriteProbeResult> {
  const name = `.freebootarr-write-probe-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
  const target = path.join(directory, name);

  let handle;
  try {
    // `wx` refuses to clobber: if the name somehow exists, this fails rather
    // than writing into somebody else's file.
    handle = await fs.open(target, "wx", 0o600);
  } catch (error) {
    return { ok: false, reason: failureReason(error), detail: messageOf(error) };
  }

  try {
    try {
      await handle.writeFile(PROBE_BYTES, "utf8");
      await handle.sync().catch(() => undefined);
    } catch (error) {
      return { ok: false, reason: failureReason(error), detail: messageOf(error) };
    } finally {
      await handle.close().catch(() => undefined);
    }

    let readBack: string;
    try {
      readBack = await fs.readFile(target, "utf8");
    } catch (error) {
      return { ok: false, reason: failureReason(error), detail: messageOf(error) };
    }
    if (readBack !== PROBE_BYTES) {
      return {
        ok: false,
        reason: "read-back-mismatch",
        detail: `wrote ${PROBE_BYTES.length} bytes and read ${readBack.length} back`,
      };
    }
    return { ok: true };
  } finally {
    await fs.unlink(target).catch(() => undefined);
  }
}

async function canRead(target: string): Promise<boolean> {
  try {
    await fs.access(target, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

/** The distinct targets of a mount table, `/` included and sorted. */
function mountTargetsFrom(entries: readonly MountEntry[]): string[] {
  const targets = new Set(entries.map((entry) => entry.target));
  // Every absolute path is under `/`, so the root is a target even when the
  // table does not list it — a container's overlay usually does, a chroot's does
  // not.
  if (!targets.has("/")) targets.add("/");
  return [...targets].sort();
}

async function mountTargets(): Promise<string[]> {
  return mountTargetsFrom(await readMountEntries());
}

/** The mount targets this process sees, `/` included; only `/` where there is no procfs. */
export async function listMountTargets(): Promise<string[]> {
  return mountTargets();
}

/**
 * The mount a path lives on: the deepest mount target at or above it.
 *
 * `link()` and `rename()` refuse to cross a mount even when both sides report
 * one device, and two bind mounts of one disk are exactly that. Pass a real
 * path; nothing is resolved here.
 */
export function mountOf(target: string, targets: readonly string[]): string {
  const resolved = path.resolve(target);
  let found = "/";
  for (const mountTarget of targets) {
    if (mountTarget.length > found.length && isUnder(mountTarget, resolved)) found = mountTarget;
  }
  return found;
}

/**
 * Every directory this process could plausibly be pointed at.
 *
 * Mount targets first (the ones worth choosing), then their immediate children.
 * A child is **not** a mount: it lives inside the volume, which is often what you
 * want — `/downloads/complete` beside `/downloads/incomplete` — so it inherits its
 * parent's durability rather than being marked ephemeral.
 */
export async function listFsRoots(
  options: {
    readonly maxChildren?: number;
    readonly mountTargets?: readonly string[];
    /** A parsed mount table, so a test can supply a fake `/proc/mounts`. */
    readonly mounts?: readonly MountEntry[];
  } = {},
): Promise<FsRootCandidate[]> {
  const maxChildren = options.maxChildren ?? 50;
  const entries = (options.mounts ?? await readMountEntries()).filter(
    (entry) => !isPseudo(entry.target),
  );
  const targets = options.mountTargets ?? mountTargetsFrom(entries);
  // The last line for a target is the mount a person can see: a later mount
  // hides an earlier one on the same path.
  const byTarget = new Map<string, MountEntry>();
  for (const entry of entries) byTarget.set(entry.target, entry);
  const out: FsRootCandidate[] = [];
  const seen = new Set<string>();

  for (const target of targets) {
    if (!(await isDirectory(target))) continue;
    // `/` is a mount (overlay) and it is also the one whose writes vanish, so
    // `mount` is reserved for a volume a person added on purpose.
    const ephemeral = target === "/";
    const identity = identityOf(byTarget.get(target));
    if (!seen.has(target)) {
      seen.add(target);
      out.push({
        path: target,
        mount: !ephemeral,
        ephemeral,
        writable: await canWrite(target),
        children: [],
        ...identity,
      });
    }

    let listed;
    try {
      listed = await fs.readdir(target, { withFileTypes: true });
    } catch {
      continue;
    }
    const children: string[] = [];
    for (const entry of listed) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const child = target === "/" ? `/${entry.name}` : path.join(target, entry.name);
      // A child that is its own mount is reported in its own right.
      if (targets.includes(child)) continue;
      if (isPseudo(child)) continue;
      children.push(child);
      if (children.length >= maxChildren) break;
    }
    children.sort();

    const index = out.findIndex((candidate) => candidate.path === target);
    if (index !== -1) {
      const existing = out[index];
      if (existing !== undefined) out[index] = { ...existing, children };
    }
    for (const child of children) {
      if (seen.has(child)) continue;
      seen.add(child);
      out.push({
        path: child,
        mount: false,
        ephemeral,
        writable: await canWrite(child),
        children: [],
        ...identity,
      });
    }
  }

  return out;
}

/**
 * What one specific path is.
 *
 * The setup route uses this to refuse a typo: a path that does not exist must be
 * a refusal, not a directory created inside a container's writable layer.
 */
export async function describeFsPath(
  target: string,
  options: { readonly probe?: boolean } = {},
): Promise<FsPathDescription> {
  const server = processIdentity();
  const absent: FsPathDescription = {
    exists: false,
    directory: false,
    readable: false,
    writable: false,
    mount: false,
    ephemeral: false,
    ownerUid: null,
    ownerGid: null,
    mode: null,
    serverUid: server.uid,
    serverGid: server.gid,
    statError: null,
  };
  if (typeof target !== "string" || !target.startsWith("/")) return absent;

  const resolved = path.resolve(target);
  let stat;
  try {
    stat = await fs.stat(resolved);
  } catch (error) {
    const raw =
      typeof error === "object" && error !== null && "code" in error
        ? (error as { code?: unknown }).code
        : undefined;
    const code = typeof raw === "string" ? raw : "";
    return { ...absent, statError: code.length === 0 ? null : code };
  }
  if (!stat.isDirectory()) {
    // The path is there and is not a folder: a real answer, and not a missing one.
    return { ...absent, exists: true, statError: null };
  }

  const targets = await mountTargets();
  // Durable when it is at or under a mount target other than `/`.
  const durable = targets.some((mountTarget) => mountTarget !== "/" && isUnder(mountTarget, resolved));
  const writable = await canWrite(resolved);
  // The probe costs a create/read/delete, so it is opt-in: the listing stays
  // cheap and the save path — where being wrong actually hurts — asks for it.
  const probe =
    options.probe === true && writable ? await probeWrite(resolved) : undefined;
  return {
    exists: true,
    directory: true,
    readable: await canRead(resolved),
    writable,
    mount: targets.includes(resolved) && resolved !== "/",
    ephemeral: !durable,
    ownerUid: stat.uid,
    ownerGid: stat.gid,
    mode: modeBits(stat.mode),
    serverUid: server.uid,
    serverGid: server.gid,
    statError: null,
    ...(probe === undefined ? {} : { probe }),
  };
}
