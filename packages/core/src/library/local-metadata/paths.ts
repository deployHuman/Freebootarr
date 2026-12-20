/**
 * Path resolution and directory listing under the optional library root.
 *
 * A candidate or directory outside the root, a symlink without a root, or a
 * non-regular file becomes a warning rather than a read.
 */

import { promises as fs, type Stats } from "node:fs";
import path from "node:path";

import { messageOf } from "../../errors.js";
import { isUnder } from "../../fs/containment.js";
import type { Candidate, ContextResult, DirectoryEntry, LocalMetadataOptions, ReadContext } from "./types.js";
import { warning } from "./text.js";

async function createContext(options: LocalMetadataOptions | undefined): Promise<ContextResult> {
  const requested = options?.root;
  if (requested === undefined) {
    return { ok: true, context: { root: null, warnings: [] } };
  }
  const absolute = path.resolve(requested);
  try {
    const root = await fs.realpath(absolute);
    const stat = await fs.stat(root);
    if (!stat.isDirectory()) {
      return { ok: false, warnings: [warning(`root ${absolute} is not a directory`)] };
    }
    return { ok: true, context: { root, warnings: [] } };
  } catch (error) {
    return {
      ok: false,
      warnings: [warning(`root ${absolute} could not be resolved: ${messageOf(error)}`)],
    };
  }
}

async function realPath(file: string): Promise<string | null> {
  try {
    return await fs.realpath(file);
  } catch {
    return null;
  }
}

async function statOf(file: string): Promise<Stats | null> {
  try {
    return await fs.stat(file);
  } catch {
    return null;
  }
}

/**
 * A metadata or artwork candidate: a regular file inside the supplied root.
 *
 * Without a root a symlink is never followed, because the caller gave no
 * boundary to prove the target is inside. With a root the link may resolve,
 * but only to a regular file under that root.
 */
async function resolveCandidate(candidate: string, context: ReadContext): Promise<Candidate> {
  let stat: Stats;
  try {
    stat = await fs.lstat(candidate);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { ok: false, warning: null };
    return {
      ok: false,
      warning: warning(`${candidate} could not be inspected: ${messageOf(error)}`),
    };
  }

  if (stat.isSymbolicLink()) {
    if (context.root === null) {
      return { ok: false, warning: warning(`${candidate} is a symbolic link; not followed`) };
    }
    const real = await realPath(candidate);
    if (real === null) {
      return { ok: false, warning: warning(`${candidate} could not be resolved; skipped`) };
    }
    if (!isUnder(context.root, real)) {
      return { ok: false, warning: warning(`${candidate} resolves outside ${context.root}; skipped`) };
    }
    const target = await statOf(real);
    if (target === null || !target.isFile()) {
      return { ok: false, warning: warning(`${candidate} does not resolve to a regular file; skipped`) };
    }
    return { ok: true, path: real };
  }

  if (!stat.isFile()) {
    return { ok: false, warning: warning(`${candidate} is not a regular file; skipped`) };
  }

  if (context.root !== null) {
    const real = await realPath(candidate);
    if (real === null) {
      return { ok: false, warning: warning(`${candidate} could not be resolved; skipped`) };
    }
    if (!isUnder(context.root, real)) {
      return { ok: false, warning: warning(`${candidate} resolves outside ${context.root}; skipped`) };
    }
    return { ok: true, path: real };
  }

  return { ok: true, path: candidate };
}

async function resolveInputFile(file: string, context: ReadContext): Promise<string | null> {
  const absolute = path.resolve(file);
  if (context.root === null) return absolute;
  const real = await realPath(absolute);
  if (real === null) {
    context.warnings.push(warning(`${absolute} could not be resolved; refused`));
    return null;
  }
  if (!isUnder(context.root, real)) {
    context.warnings.push(warning(`${absolute} resolves outside ${context.root}; refused`));
    return null;
  }
  const stat = await statOf(real);
  if (stat === null || !stat.isFile()) {
    context.warnings.push(warning(`${absolute} is not a regular file; refused`));
    return null;
  }
  return real;
}

/** A directory is never followed through a symlink, for series discovery above all. */
async function resolveDirectory(dir: string, context: ReadContext): Promise<string | null> {
  const absolute = path.resolve(dir);
  let stat: Stats;
  try {
    stat = await fs.lstat(absolute);
  } catch (error) {
    context.warnings.push(warning(`${absolute} could not be read: ${messageOf(error)}`));
    return null;
  }
  if (stat.isSymbolicLink()) {
    context.warnings.push(warning(`${absolute} is a symbolic link; not followed`));
    return null;
  }
  if (!stat.isDirectory()) {
    context.warnings.push(warning(`${absolute} is not a directory`));
    return null;
  }
  if (context.root === null) return absolute;
  const real = await realPath(absolute);
  if (real === null) {
    context.warnings.push(warning(`${absolute} could not be resolved`));
    return null;
  }
  if (!isUnder(context.root, real)) {
    context.warnings.push(warning(`${absolute} resolves outside ${context.root}; refused`));
    return null;
  }
  return real;
}

async function listDirectory(dir: string, context: ReadContext): Promise<DirectoryEntry[] | null> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries
      .map((entry) => ({ name: entry.name, lower: entry.name.toLowerCase() }))
      .sort((left, right) => {
        if (left.lower !== right.lower) return left.lower < right.lower ? -1 : 1;
        return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
      });
  } catch (error) {
    context.warnings.push(warning(`${dir} could not be listed: ${messageOf(error)}`));
    return null;
  }
}

/** Every real spelling of a name, so `movie.NFO` is found on a case-sensitive disk. */
function namesMatching(entries: readonly DirectoryEntry[], name: string): string[] {
  const lower = name.toLowerCase();
  return entries.filter((entry) => entry.lower === lower).map((entry) => entry.name);
}

export {
  createContext,
  listDirectory,
  namesMatching,
  resolveCandidate,
  resolveDirectory,
  resolveInputFile,
};
