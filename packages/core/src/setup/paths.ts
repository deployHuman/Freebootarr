/**
 * One level of a directory, for the folder picker.
 *
 * The origin list is enough to *find* a share, not to *choose a folder inside
 * it*: a library is usually one level below the mount (`/mnt/nas/filmer`, not
 * `/mnt/nas`), and a person should click it rather than type it. So this module
 * answers "what is in this directory" — and nothing else. It does not resolve
 * symlinks into the listing's identity, it does not probe writes, and it never
 * opens a database: `writable` is `fs.access(W_OK)` exactly as `listFsRoots`
 * answers it, because a write *probe* belongs to the save path where being
 * wrong actually costs something.
 *
 * Two behaviours are load-bearing:
 *
 * 1. **The filter runs before the cap.** `query` narrows the names, then the
 *    sorted list is cut to `maxEntries`, and `total` reports how many matched
 *    before the cut. A 340-entry season folder pages; it does not report "340
 *    entries" over a list of 200 with no way to tell anything is missing.
 * 2. **The read races a timer.** A mount whose server went away does not fail —
 *    it waits, for minutes, and a page that waits with it looks broken. Every
 *    answer here is bounded by `timeoutMs` (the `setup.folder_timeout_ms`
 *    setting), and a timeout is a normal answer with `unreadable` set, never a
 *    hang and never a thrown error. The bound has to
 *    clear a share that is *alive but queued*: a CIFS directory read waiting
 *    behind other reads of the same session takes seconds, not milliseconds, and
 *    a first read of an idle mount is slower still. A bound that fires on a
 *    healthy share reports a broken folder to someone whose folder is fine, so
 *    the default is the slowest a working share is expected to be, not the
 *    fastest a broken one is caught. The same applies to a missing directory and to a permission
 *    refusal: those are sentences with the code in them, because "this folder
 *    needs a different user" is something a person can act on.
 *
 * Identity is inherited, not invented. A folder inside a mount is not a mount:
 * it carries the `source`, `fstype` and `share` of the deepest mount target at
 * or above it, using the same rule `listFsRoots` uses. `/` counts as a mount and
 * is the one whose writes vanish with the container, so `ephemeral` is derived
 * from the mount a path sits on rather than guessed per entry.
 */

import fs from "node:fs/promises";
import path from "node:path";

import { CONFIG } from "../config/index.js";
import { mapBounded } from "../concurrency.js";
import { isUnder } from "../fs/containment.js";
import { FS_TIMED_OUT, withFsDeadline } from "../fs/deadline.js";
import { listFsRoots, mountOf, type FsRootCandidate } from "../fs/roots.js";
import { canWrite, identityOf, isDirectory, readMountEntries } from "../fs/probes.js";
import type { MountEntry } from "../storage/types.js";
import { isBrowsableOrigin, isNoiseEntry } from "./path-filters.js";
import { messageOf } from "../errors.js";

/** One directory a person can descend into; the picker renders these rows. */
export interface PathEntry {
  readonly name: string;
  readonly path: string;
  /** This path is itself a mount target, not a folder inside one. */
  readonly mount: boolean;
  /** It lives on the container's writable layer, so a recreate takes it. */
  readonly ephemeral: boolean;
  /** `fs.access(W_OK)`, no probe: cheap enough to answer for every row. */
  readonly writable: boolean;
  /** `//host/share` or `host:/export`, inherited from the mount it sits on. */
  readonly source?: string;
  readonly fstype?: string;
  readonly share?: {
    readonly protocol: "smb" | "nfs";
    readonly host: string;
    readonly name: string;
  };
}

export interface FolderListing {
  /** The directory listed, resolved absolute; `/` for the origin list. */
  readonly path: string;
  /** `null` at `/`; the origin list has no parent either. */
  readonly parent: string | null;
  /** True when this is the origin list rather than a directory's children. */
  readonly origins: boolean;
  readonly entries: readonly PathEntry[];
  /** Matching entries before `maxEntries` cut the list. */
  readonly total: number;
  readonly truncated: boolean;
  /** A sentence when readdir failed or timed out; `null` on success. */
  readonly unreadable: string | null;
}

export interface FolderQuery {
  /** Absent asks for the origins; an absolute path asks for its children. */
  readonly path?: string | undefined;
  /** Case-insensitive substring on the name, applied before the cap. */
  readonly query?: string | undefined;
  /** Include dotfiles and NAS housekeeping folders. */
  readonly showSystem?: boolean | undefined;
  readonly maxEntries?: number | undefined;
  /** A root the picker must not hide, whatever the visibility rules say. */
  readonly configured?: string | undefined;
  readonly timeoutMs?: number | undefined;
  /**
   * A parsed mount table, so a test supplies a fake `/proc/mounts` instead of
   * this host's. Absent means the real read, which never opens a database.
   */
  readonly mounts?: readonly MountEntry[] | undefined;
}

/** The shapes a homelab mounts media on, shown before the system directories. */
const FIRST_ORIGIN_PREFIXES = ["/mnt", "/media"];

function nameOf(target: string): string {
  return target === "/" ? "/" : path.basename(target);
}

/**
 * The bound a listing waits, from the value the caller resolved.
 *
 * This module does not read settings: `CONFIG` is the frozen spec, and the
 * operator's override lives in the settings store behind `effectiveSettings()`,
 * which opens the database — the one thing a pure directory reader must not do.
 * The route resolves `setup.folder_timeout_ms` and passes it, so the knob an
 * operator edits is the number that actually bounds the wait. The spec's own
 * bounds still clamp whatever arrives, because a bound that fires on a healthy
 * share is the bug this number exists to avoid, and a client cannot ask for
 * "no bound at all".
 */
function timeoutOf(requested: number | undefined): number {
  const spec = CONFIG.setup.folderTimeoutMs;
  const floor = spec.min ?? spec.default;
  const ceiling = spec.max ?? spec.default;
  if (requested === undefined || !Number.isFinite(requested) || requested <= 0) {
    return spec.default;
  }
  return Math.min(Math.max(Math.floor(requested), floor), ceiling);
}

/** The same rule for the row cap, from `setup.folder_max_entries`. */
function capOf(requested: number | undefined): number {
  const spec = CONFIG.setup.folderMaxEntries;
  const floor = spec.min ?? spec.default;
  const ceiling = spec.max ?? spec.default;
  if (requested === undefined || !Number.isFinite(requested) || requested < 1) {
    return spec.default;
  }
  return Math.min(Math.max(Math.floor(requested), floor), ceiling);
}

function errorCode(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : "";
}

function readFailure(target: string, error: unknown): string {
  const code = errorCode(error);
  const message = messageOf(error);
  const label = code.length === 0 ? "" : ` (${code})`;
  return `${target} could not be read${label}: ${message}`;
}

function timeoutFailure(timeoutMs: number): string {
  return `the folder did not answer within ${timeoutMs}ms`;
}

interface MountTable {
  readonly targets: readonly string[];
  readonly entries: ReadonlyMap<string, MountEntry>;
}

function tableOf(mounts: readonly MountEntry[]): MountTable {
  const targets = new Set(mounts.map((entry) => entry.target));
  // Every absolute path is under `/`; the root is the one whose writes vanish.
  targets.add("/");
  const entries = new Map<string, MountEntry>();
  // A later line for a target hides an earlier one on the same path.
  for (const entry of mounts) entries.set(entry.target, entry);
  return { targets: [...targets], entries };
}

interface MountFacts {
  readonly mount: boolean;
  readonly ephemeral: boolean;
  readonly entry: MountEntry | undefined;
}

function factsOf(target: string, table: MountTable): MountFacts {
  const mountTarget = mountOf(target, table.targets);
  return {
    mount: target !== "/" && mountTarget === target,
    ephemeral: mountTarget === "/",
    entry: table.entries.get(mountTarget),
  };
}

function candidateIdentity(
  candidate: FsRootCandidate,
): Pick<PathEntry, "source" | "fstype" | "share"> {
  return {
    ...(candidate.source === undefined ? {} : { source: candidate.source }),
    ...(candidate.fstype === undefined ? {} : { fstype: candidate.fstype }),
    ...(candidate.share === undefined ? {} : { share: candidate.share }),
  };
}

function emptyListing(target: string, parent: string | null, unreadable: string): FolderListing {
  return {
    path: target,
    parent,
    origins: false,
    entries: [],
    total: 0,
    truncated: false,
    unreadable,
  };
}

/** Natural, numeric-aware order: `Episode 2` before `Episode 10`. */
function compareNames(a: string, b: string): number {
  return nameOf(a).localeCompare(nameOf(b), undefined, { numeric: true });
}

/**
 * Keep the `keep` earliest names, in order, as they stream past.
 *
 * A folder can hold more entries than the picker will ever show, and a person
 * still needs `Episode 2` before `Episode 10`. Retaining the sorted window
 * means the listing can report the true match count without holding every
 * child's path, and `keep` of `maxEntries + 1` is enough to answer "is there
 * another page" without a second pass.
 */
function keepEarliest(names: string[], child: string, keep: number): void {
  const last = names[names.length - 1];
  if (names.length >= keep && last !== undefined && compareNames(child, last) >= 0) return;
  let low = 0;
  let high = names.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const candidate = names[mid];
    if (candidate !== undefined && compareNames(candidate, child) <= 0) low = mid + 1;
    else high = mid;
  }
  if (low >= keep) return;
  names.splice(low, 0, child);
  if (names.length > keep) names.pop();
}

function originRank(target: string): number {
  return FIRST_ORIGIN_PREFIXES.some((prefix) => isUnder(prefix, target)) ? 0 : 1;
}

function compareOrigins(a: PathEntry, b: PathEntry): number {
  const rank = originRank(a.path) - originRank(b.path);
  if (rank !== 0) return rank;
  return a.path.localeCompare(b.path, undefined, { numeric: true });
}

/** One origin row: a mount target, so it is durable by definition. */
function originOf(candidate: FsRootCandidate): PathEntry {
  return {
    name: nameOf(candidate.path),
    path: candidate.path,
    mount: candidate.mount,
    ephemeral: false,
    writable: candidate.writable,
    ...candidateIdentity(candidate),
  };
}

/**
 * The configured root when the listing did not produce it: the setting can name
 * a folder one level below a mount, or a path no candidate covers. It is only
 * added when it exists — a picker must never invent a directory.
 */
async function configuredOrigin(
  target: string,
  candidates: readonly FsRootCandidate[],
  mounts: readonly MountEntry[],
): Promise<PathEntry | null> {
  const known = candidates.find((candidate) => candidate.path === target);
  if (known !== undefined) {
    return {
      name: nameOf(known.path),
      path: known.path,
      mount: known.mount,
      ephemeral: known.ephemeral,
      writable: known.writable,
      ...candidateIdentity(known),
    };
  }
  if (!(await isDirectory(target))) return null;
  const facts = factsOf(target, tableOf(mounts));
  return {
    name: nameOf(target),
    path: target,
    mount: facts.mount,
    ephemeral: facts.ephemeral,
    writable: await canWrite(target),
    ...identityOf(facts.entry),
  };
}

async function buildOrigins(query: FolderQuery): Promise<FolderListing> {
  const configured = (query.configured ?? "").trim();
  const mounts = query.mounts ?? (await readMountEntries());
  const candidates = await listFsRoots({ mounts });
  const showSystem = query.showSystem === true;

  const entries: PathEntry[] = [];
  for (const candidate of candidates) {
    if (!candidate.mount) continue;
    const entry = originOf(candidate);
    if (
      !showSystem &&
      !isBrowsableOrigin({
        path: entry.path,
        ...(entry.share === undefined ? {} : { share: entry.share }),
        configured: configured.length > 0 && entry.path === configured,
      })
    ) {
      continue;
    }
    entries.push(entry);
  }

  if (configured.length > 0 && !entries.some((entry) => entry.path === configured)) {
    const extra = await configuredOrigin(configured, candidates, mounts);
    if (extra !== null) entries.push(extra);
  }

  entries.sort(compareOrigins);
  if (configured.length > 0) {
    const index = entries.findIndex((entry) => entry.path === configured);
    if (index > 0) {
      const [first] = entries.splice(index, 1);
      if (first !== undefined) entries.unshift(first);
    }
  }

  return {
    path: "/",
    parent: null,
    origins: true,
    entries,
    total: entries.length,
    truncated: false,
    unreadable: null,
  };
}

async function entryOf(target: string, table: MountTable): Promise<PathEntry> {
  const facts = factsOf(target, table);
  return {
    name: nameOf(target),
    path: target,
    mount: facts.mount,
    ephemeral: facts.ephemeral,
    writable: await canWrite(target),
    ...identityOf(facts.entry),
  };
}

async function buildDirectory(
  target: string,
  query: FolderQuery,
  table: MountTable,
): Promise<FolderListing> {
  const parent = target === "/" ? null : path.dirname(target);
  const maxEntries = capOf(query.maxEntries);
  const needle = (query.query ?? "").trim().toLowerCase();
  const showSystem = query.showSystem === true;

  // Streamed, not `readdir` followed by a sort of everything: a directory on a
  // share can hold far more children than the picker shows, and neither the
  // listing nor the concurrent `entryOf` work should grow with it. Only the
  // earliest `maxEntries + 1` names are retained, which is exactly what the
  // sorted page and its "more entries exist" flag need.
  const keep = maxEntries + 1;
  const children: string[] = [];
  let total = 0;
  const opened = await fs.opendir(target).then(
    (dir) => ({ ok: true as const, dir }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  if (!opened.ok) return emptyListing(target, parent, readFailure(target, opened.error));
  const directory = opened.dir;
  try {
    for await (const dirent of directory) {
      if (!showSystem && isNoiseEntry(dirent.name)) continue;
      if (needle.length > 0 && !dirent.name.toLowerCase().includes(needle)) continue;
      const child = target === "/" ? `/${dirent.name}` : path.join(target, dirent.name);
      if (!dirent.isDirectory()) {
        // A regular file is never a choice. Anything else — a symlink to a
        // folder, or a type the network filesystem did not report — is decided
        // by stat, and one whose target cannot be read is dropped rather than
        // shown as a guess.
        if (dirent.isFile()) continue;
        if (!(await isDirectory(child))) continue;
      }
      total += 1;
      keepEarliest(children, child, keep);
    }
  } catch (error) {
    return emptyListing(target, parent, readFailure(target, error));
  } finally {
    await directory.close().catch(() => undefined);
  }

  const entries = await mapBounded(
    children.slice(0, maxEntries),
    CONFIG.library.readConcurrency.default,
    (child) => entryOf(child, table),
  );
  return {
    path: target,
    parent,
    origins: false,
    entries,
    total,
    truncated: total > entries.length,
    unreadable: null,
  };
}

function requireListingPath(value: string): string {
  if (typeof value !== "string" || !value.startsWith("/")) {
    throw new RangeError("path must be an absolute path");
  }
  if (value.split("/").includes("..")) {
    throw new RangeError('path must not contain a ".." segment');
  }
  if (value.includes("\0")) {
    throw new RangeError("path must not contain a null byte");
  }
  return value;
}

/**
 * The picker's one read.
 *
 * No `path` is the origin list — the mounts worth choosing, in the order a
 * person reads them; a `path` is that directory's children, filtered, sorted,
 * capped and timed. Every refusal a user can cause is a value (`unreadable`),
 * and the only thing thrown is a `RangeError` for a path the route should turn
 * into a 400 rather than pretend to answer.
 */
export async function listFolder(query: FolderQuery = {}): Promise<FolderListing> {
  const timeoutMs = timeoutOf(query.timeoutMs);

  if (query.path === undefined) {
    const timed = await withFsDeadline(buildOrigins(query), timeoutMs);
    if (timed === FS_TIMED_OUT) {
      return {
        path: "/",
        parent: null,
        origins: true,
        entries: [],
        total: 0,
        truncated: false,
        unreadable: `the origin list did not answer within ${timeoutMs}ms`,
      };
    }
    return timed;
  }

  const target = path.resolve(requireListingPath(query.path));
  const parent = target === "/" ? null : path.dirname(target);
  const mounts = query.mounts ?? (await readMountEntries());
  const timed = await withFsDeadline(buildDirectory(target, query, tableOf(mounts)), timeoutMs);
  if (timed === FS_TIMED_OUT) {
    return emptyListing(target, parent, timeoutFailure(timeoutMs));
  }
  return timed;
}
