/**
 * The external unpacker: an archive tool this process runs, and the guards that
 * make running one safe.
 *
 * The in-process reader understands classic ZIP. Everything else — 7z, a
 * compressed or solid RAR, bzip2, xz — needs a decompressor Node does not have,
 * so the import pass can call one program: 7-Zip (`7zz`), which reads all of
 * them. The choice is a setting, the adapter is an interface, and adding a
 * second tool later means adding a class, not touching the import service.
 *
 * The safety story is **list first, extract second**. A tool will happily write
 * `../../etc/something` or an entry that expands to a terabyte, so nothing is
 * extracted until its own technical listing has been read and every name,
 * size and flat cost has passed the same rules the in-process reader applies.
 * After extraction the files on disk are compared with the listing again, so a
 * tool that lied, stopped early or changed the archive underneath us is a
 * recorded refusal rather than a half-placed set.
 *
 * Nothing here chooses a library target or deletes anything. The caller owns the
 * destination, which is the temporary folder beside the download.
 */

import { spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { promises as fs } from "node:fs";
import path from "node:path";

import { BYTES_PER_MB, CONFIG } from "../config/index.js";
import { messageOf } from "../errors.js";
import { loggerFor } from "../logs/root.js";
import { displaySafe } from "../text/names.js";
import { normalizeEntryName } from "./entry-name.js";
import type { ImportRefusalReport } from "./types.js";
import { reviewArchive, type ArchiveEntryFacts, type UnpackLimits } from "./archive-policy.js";

/** One file an archive claims to hold, as the tool describes it before extraction. */
export interface ToolEntry {
  readonly relativeName: string;
  readonly sizeBytes: number;
  readonly packedBytes: number;
  readonly encrypted: boolean;
  readonly link: boolean;
  readonly directory: boolean;
}

export interface ToolListing {
  readonly tool: string;
  readonly archivePath: string;
  /** Size and write time of the archive the listing describes, re-checked before extraction. */
  readonly archiveSize: number;
  readonly archiveMtimeMs: number;
  readonly entries: readonly ToolEntry[];
  readonly refusals: readonly ImportRefusalReport[];
}

export type ToolListResult =
  | { readonly ok: true; readonly listing: ToolListing }
  | { readonly ok: false; readonly refusal: ImportRefusalReport };

export type ToolExtraction =
  | { readonly ok: true; readonly files: readonly ToolEntry[] }
  | { readonly ok: false; readonly refusal: ImportRefusalReport };

/** What the import pass needs from any unpacker. */
export interface ArchiveTool {
  readonly id: string;
  /** The tool's own version line, or null when it cannot say. Cached per process. */
  version(): Promise<string | null>;
  list(archivePath: string, limits: UnpackLimits): Promise<ToolListResult>;
  extract(listing: ToolListing, destination: string): Promise<ToolExtraction>;
}

export type ArchiveToolChoice = "auto" | "none" | "7zz";

/**
 * Parse the technical listing 7-Zip prints for `l -slt`.
 *
 * The output is blocks of `Key = Value` separated by blank lines: the first
 * block describes the archive itself, then a dashed line, then one block per
 * entry. Only the fields the import pass needs are read; anything a later 7-Zip
 * adds is ignored rather than misread.
 */
export function parseSevenZipListing(output: string, archivePath: string): ToolEntry[] {
  const blocks: { readonly fields: Record<string, string>; readonly afterSeparator: boolean }[] = [];
  let current: Record<string, string> = {};
  let afterSeparator = false;

  const flush = (): void => {
    if (Object.keys(current).length === 0) return;
    blocks.push({ fields: current, afterSeparator });
    current = {};
  };

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (line.trim().length === 0) {
      flush();
      continue;
    }
    if (/^-{3,}$/.test(line.trim())) {
      flush();
      afterSeparator = true;
      continue;
    }
    const at = line.indexOf(" = ");
    if (at < 0) continue;
    current[line.slice(0, at).trim()] = line.slice(at + 3).trim();
  }
  flush();

  const entries: ToolEntry[] = [];
  for (const block of blocks) {
    // Everything before the dashed line describes the archive, not an entry in
    // it. The flag is captured per block: a single "seen a separator" variable
    // would let the archive block through once a later block set it.
    if (!block.afterSeparator) continue;
    const fields = block.fields;
    const name = fields.Path;
    if (name === undefined) continue;
    if (name === archivePath || name === path.basename(archivePath)) {
      if (fields.Size === undefined) continue;
    }
    const directory = fields.Folder === "+" || name.endsWith("/");
    const size = Number(fields.Size ?? 0);
    const normalized = normalizeEntryName(name);
    entries.push({
      // A directory's trailing separator is not part of its name; stripping it
      // keeps the entry comparable with what a walk of the output folder sees.
      relativeName: directory ? normalized.replace(/\/+$/, "") : normalized,
      sizeBytes: Number.isFinite(size) && size >= 0 ? size : 0,
      packedBytes: Number(fields["Packed Size"] ?? size) || 0,
      encrypted: fields.Encrypted === "+",
      link: fields["Symbolic Link"] !== undefined || /(^|\s)L(\s|$)/.test(fields.Attributes ?? ""),
      directory,
    });
  }
  return entries;
}

/**
 * The listing as policy facts.
 *
 * The rules themselves are in `archive-policy.ts` — the same ones the ZIP
 * reader applies — so a set this adapter accepts is a set the in-process reader
 * would accept, and the other way round.
 */
function factsOf(entry: ToolEntry): ArchiveEntryFacts {
  return {
    rawName: entry.relativeName,
    sizeBytes: entry.sizeBytes,
    packedBytes: entry.packedBytes,
    isDirectory: entry.directory,
    isLink: entry.link,
    isEncrypted: entry.encrypted,
  };
}

/** Review a tool's listing with the shared rules; the files the plan allows. */
export function reviewToolListing(
  archivePath: string,
  entries: readonly ToolEntry[],
  limits: UnpackLimits,
): { readonly refusals: readonly ImportRefusalReport[]; readonly plan: readonly ToolEntry[] } {
  const review = reviewArchive(archivePath, entries.map(factsOf), limits);
  if (review.fatal !== null) return { refusals: [review.fatal], plan: [] };
  return {
    refusals: review.refusals,
    plan: review.plan.map((allowed) => entries[allowed.index]).filter((entry) => entry !== undefined),
  };
}

interface RunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  /** The tool printed more than `maxOutputBytes`; it was stopped. */
  readonly overflowed: boolean;
}

/**
 * Run the tool once, with a timeout and an output bound.
 *
 * The timeout is the operator's setting; the output bound is not. A listing of
 * a hostile archive can be gigabytes of text, and the entry caps are checked
 * *after* the listing is parsed — so without this the guard would run only once
 * the process had already held the whole thing in memory. Past the bound the
 * child is killed and the caller refuses the archive by name.
 */
function runTool(
  binary: string,
  args: readonly string[],
  timeoutMs: number,
  maxOutputBytes: number,
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, [...args], {
      stdio: ["ignore", "pipe", "pipe"],
      // A tool is not a shell: no shell, no inherited env tricks, no stdin.
      shell: false,
      env: process.env,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let captured = 0;
    let timedOut = false;
    let overflowed = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    const capture = (sink: Buffer[], chunk: Buffer): void => {
      if (overflowed) return;
      captured += chunk.length;
      if (captured > maxOutputBytes) {
        overflowed = true;
        child.kill("SIGKILL");
        return;
      }
      sink.push(chunk);
    };
    child.stdout.on("data", (chunk: Buffer) => capture(out, chunk));
    child.stderr.on("data", (chunk: Buffer) => capture(err, chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        code: code ?? -1,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
        timedOut,
        overflowed,
      });
    });
  });
}

/** The 7-Zip adapter. Its listing is the only thing it trusts. */
export class SevenZipTool implements ArchiveTool {
  readonly id: string;
  readonly #binary: string;
  readonly #timeoutMs: number;
  readonly #maxOutputBytes: number;
  #version: string | null | undefined;

  constructor(options: { binary: string; timeoutMs: number; maxOutputBytes?: number }) {
    this.id = path.basename(options.binary);
    this.#binary = options.binary;
    this.#timeoutMs = options.timeoutMs;
    this.#maxOutputBytes = options.maxOutputBytes ?? CONFIG.import.unpackOutputMegabytes.default * BYTES_PER_MB;
  }

  async version(): Promise<string | null> {
    if (this.#version !== undefined) return this.#version;
    try {
      const result = await runTool(
        this.#binary,
        ["i"],
        Math.min(this.#timeoutMs, CONFIG.import.unpackProbeSeconds.default * 1_000),
        this.#maxOutputBytes,
      );
      const line = result.stdout
        .split(/\r?\n/)
        .map((value) => value.trim())
        .find((value) => /^7-Zip\b/i.test(value));
      this.#version = line ?? null;
    } catch {
      this.#version = null;
    }
    return this.#version;
  }

  async list(archivePath: string, limits: UnpackLimits): Promise<ToolListResult> {
    const started = Date.now();
    const log = loggerFor("import.unpack");
    let stat;
    try {
      stat = await fs.stat(archivePath);
    } catch {
      return {
        ok: false,
        refusal: {
          path: archivePath,
          code: "archive-damaged",
          message: `"${archivePath}" cannot be read before unpacking`,
        },
      };
    }
    let result: RunResult;
    try {
      result = await runTool(
        this.#binary,
        ["l", "-slt", "-bd", "--", archivePath],
        this.#timeoutMs,
        this.#maxOutputBytes,
      );
    } catch (error) {
      return { ok: false, refusal: toolUnavailable(this.id, archivePath, error) };
    }
    if (result.overflowed) {
      log.warn("archive listing exceeded the output bound", {
        archive: archivePath,
        maxOutputBytes: this.#maxOutputBytes,
      });
      return {
        ok: false,
        refusal: {
          path: archivePath,
          code: "archive-cap",
          message: `"${archivePath}" listed more than ${this.#maxOutputBytes} bytes of text; it holds more entries than this process will read`,
        },
      };
    }
    if (result.timedOut) {
      log.warn("archive listing timed out", { archive: archivePath, timeoutMs: this.#timeoutMs });
      return {
        ok: false,
        refusal: {
          path: archivePath,
          code: "archive-timeout",
          message: `"${archivePath}" took longer than ${this.#timeoutMs} ms to list`,
        },
      };
    }
    if (result.code !== 0 && !/^7-Zip/i.test(result.stdout.trim())) {
      log.warn("archive could not be listed", {
        archive: archivePath,
        exit: result.code,
        detail: firstLine(result.stderr) ?? firstLine(result.stdout) ?? null,
      });
      return {
        ok: false,
        refusal: {
          path: archivePath,
          code: "archive-damaged",
          message: `${this.id} could not open "${archivePath}": ${firstLine(result.stderr) ?? firstLine(result.stdout) ?? `exit ${result.code}`}`,
        },
      };
    }
    const entries = parseSevenZipListing(result.stdout, archivePath);
    const review = reviewToolListing(archivePath, entries, limits);
    const refusals = [...review.refusals];
    const files = review.plan;
    log.debug("archive listed", {
      archive: archivePath,
      tool: this.id,
      entries: entries.length,
      files: files.length,
      bytes: files.reduce((sum, entry) => sum + entry.sizeBytes, 0),
      refusals: refusals.length,
      elapsedMs: Date.now() - started,
    });
    if (refusals.length > 0) {
      log.warn("archive refused at listing", {
        archive: archivePath,
        codes: [...new Set(refusals.map((refusal) => refusal.code))],
      });
    }
    return {
      ok: true,
      listing: {
        tool: this.id,
        archivePath,
        archiveSize: stat.size,
        archiveMtimeMs: stat.mtimeMs,
        entries,
        refusals,
      },
    };
  }

  async extract(listing: ToolListing, destination: string): Promise<ToolExtraction> {
    const started = Date.now();
    const log = loggerFor("import.unpack");
    let stat;
    try {
      stat = await fs.stat(listing.archivePath);
    } catch (error) {
      return { ok: false, refusal: toolUnavailable(this.id, listing.archivePath, error) };
    }
    if (stat.size !== listing.archiveSize || stat.mtimeMs !== listing.archiveMtimeMs) {
      log.warn("archive changed between listing and extraction", {
        archive: listing.archivePath,
      });
      return {
        ok: false,
        refusal: {
          path: listing.archivePath,
          code: "archive-damaged",
          message: `"${listing.archivePath}" changed between listing and extraction; nothing was unpacked`,
        },
      };
    }

    let result: RunResult;
    try {
      result = await runTool(
        this.#binary,
        ["x", "-y", "-p-", "-bd", `-o${destination}`, "--", listing.archivePath],
        this.#timeoutMs,
        this.#maxOutputBytes,
      );
    } catch (error) {
      return { ok: false, refusal: toolUnavailable(this.id, listing.archivePath, error) };
    }
    if (result.overflowed) {
      // The files on disk are still verified below only when the tool finished;
      // a runaway extractor is refused before that walk starts.
      log.warn("archive extraction exceeded the output bound", {
        archive: listing.archivePath,
        maxOutputBytes: this.#maxOutputBytes,
      });
      return {
        ok: false,
        refusal: {
          path: listing.archivePath,
          code: "archive-cap",
          message: `"${listing.archivePath}" printed more than ${this.#maxOutputBytes} bytes while extracting; it was stopped`,
        },
      };
    }
    if (result.timedOut) {
      log.warn("archive extraction timed out", {
        archive: listing.archivePath,
        timeoutMs: this.#timeoutMs,
      });
      return {
        ok: false,
        refusal: {
          path: listing.archivePath,
          code: "archive-timeout",
          message: `"${listing.archivePath}" took longer than ${this.#timeoutMs} ms to extract`,
        },
      };
    }
    // 1 is "warnings"; the files on disk are the judge below.
    if (result.code !== 0 && result.code !== 1) {
      log.warn("archive could not be extracted", {
        archive: listing.archivePath,
        exit: result.code,
        detail: firstLine(result.stderr) ?? null,
      });
      return {
        ok: false,
        refusal: {
          path: listing.archivePath,
          code: "archive-damaged",
          message: `${this.id} failed to extract "${listing.archivePath}": ${firstLine(result.stderr) ?? `exit ${result.code}`}`,
        },
      };
    }
    const verified = await verifyExtraction(listing, destination);
    if (verified.ok) {
      log.debug("archive extracted", {
        archive: listing.archivePath,
        tool: this.id,
        files: verified.files.length,
        bytes: verified.files.reduce((sum, file) => sum + file.sizeBytes, 0),
        elapsedMs: Date.now() - started,
      });
    } else {
      log.warn("extraction did not conserve its listing", {
        archive: listing.archivePath,
        code: verified.refusal.code,
      });
    }
    return verified;
  }
}

/** Compare what landed with what was listed; nothing is assumed. */
async function verifyExtraction(listing: ToolListing, destination: string): Promise<ToolExtraction> {
  const expected = new Map<string, ToolEntry>();
  for (const entry of listing.entries) {
    if (!entry.directory) expected.set(entry.relativeName, entry);
  }
  const found = new Map<string, number>();
  // A tool is an outside process: the tree it leaves is not bounded by the
  // listing it printed, so the walk stops at the same entry cap the plan uses
  // instead of materialising the whole destination first.
  const cap = CONFIG.import.unpackMaxEntries.default;
  const seen = { paths: 0 };
  try {
    const root = await fs.realpath(destination);
    const problem = await walkExtracted(root, "", listing, expected, found, cap, seen);
    if (problem !== null) return { ok: false, refusal: problem };
  } catch (error) {
    return {
      ok: false,
      refusal: {
        path: listing.archivePath,
        code: "archive-damaged",
        message: `the unpacked files could not be read back: ${firstLine(messageOf(error)) ?? "unknown error"}`,
      },
    };
  }

  for (const [name, entry] of expected) {
    const size = found.get(name);
    if (size === undefined) {
      return {
        ok: false,
        refusal: {
          path: listing.archivePath,
          code: "archive-damaged",
          message: `${listing.tool} listed "${displaySafe(name)}" and did not write it`,
        },
      };
    }
    if (size !== entry.sizeBytes) {
      return {
        ok: false,
        refusal: {
          path: listing.archivePath,
          code: "archive-damaged",
          message: `"${displaySafe(name)}" is ${size} bytes after extraction; the archive states ${entry.sizeBytes}`,
        },
      };
    }
  }

  return { ok: true, files: [...expected.values()] };
}

/**
 * Walk the destination once, comparing each file with the listing as it goes.
 *
 * The recursive `readdir` this replaces returned every path into one array and
 * then stat'ed each of them; a tool that kept writing would grow both without
 * a bound. Directories are listed one at a time here, an unlisted file is a
 * refusal the moment it is seen, and `cap` bounds the number of paths visited.
 */
async function walkExtracted(
  root: string,
  relative: string,
  listing: ToolListing,
  expected: ReadonlyMap<string, ToolEntry>,
  found: Map<string, number>,
  cap: number,
  seen: { paths: number },
): Promise<ImportRefusalReport | null> {
  const directory = relative.length === 0 ? root : path.join(root, relative);
  const handle = await fs.opendir(directory);
  try {
    for await (const dirent of handle) {
      const child = relative.length === 0 ? dirent.name : `${relative}/${dirent.name}`;
      const full = path.join(root, child);
      const stat = await fs.lstat(full);
      if (stat.isDirectory()) {
        const problem = await walkExtracted(root, child, listing, expected, found, cap, seen);
        if (problem !== null) return problem;
        continue;
      }
      // The cap counts the files the listing promised, not the directories a
      // normal release creates between them.
      seen.paths += 1;
      if (seen.paths > cap) {
        return {
          path: listing.archivePath,
          code: "archive-cap",
          message: `the unpacked files number more than ${cap} files, the per-archive cap; the rest was not read back`,
        };
      }
      if (!stat.isFile()) {
        return {
          path: listing.archivePath,
          code: "archive-entry-unsafe",
          message: `${listing.tool} wrote "${displaySafe(child)}", which is not a regular file`,
        };
      }
      const name = normalizeEntryName(child);
      if (!expected.has(name)) {
        return {
          path: listing.archivePath,
          code: "archive-damaged",
          message: `${listing.tool} wrote "${displaySafe(child)}", which the listing did not name`,
        };
      }
      found.set(name, stat.size);
    }
  } finally {
    await handle.close().catch(() => undefined);
  }
  return null;
}

function toolUnavailable(tool: string, archivePath: string, error: unknown): ImportRefusalReport {
  return {
    path: archivePath,
    code: "archive-unsupported",
    message: `"${archivePath}" needs ${tool}, which could not be run: ${firstLine(messageOf(error)) ?? "unknown error"}`,
  };
}

function firstLine(text: string): string | null {
  const line = text.split(/\r?\n/).map((value) => value.trim()).find((value) => value.length > 0);
  return line === undefined ? null : line;
}

/** The names 7-Zip is installed under; `7z` is a wrapper, `7zz` the binary. */
const SEVEN_ZIP_BINARIES = ["7zz", "7z"] as const;

async function findOnPath(name: string): Promise<string | null> {
  const entries = (process.env.PATH ?? "").split(path.delimiter).filter((value) => value.length > 0);
  for (const directory of entries) {
    const candidate = path.join(directory, name);
    try {
      await fs.access(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // Not here; the next directory may have it.
    }
  }
  return null;
}

export interface UnpackToolReport {
  readonly configured: ArchiveToolChoice;
  readonly tool: string | null;
  readonly version: string | null;
}

let cached: Promise<{ tool: ArchiveTool | null }> | null = null;

/**
 * The adapter the configuration asks for, or null when there is none.
 *
 * Resolution is cached for the process: the binary does not move, and asking
 * the filesystem on every import would be a syscall nobody reads. `auto` takes
 * the first 7-Zip on `PATH`; an explicit choice that is missing resolves to
 * nothing and the import says which tool it needed.
 */
export async function resolveArchiveTool(): Promise<ArchiveTool | null> {
  cached ??= (async () => {
    const choice = CONFIG.import.unpackTool.default;
    if (choice === "none") return { tool: null };
    const timeoutMs = CONFIG.import.unpackTimeoutSeconds.default * 1000;
    for (const name of SEVEN_ZIP_BINARIES) {
      const binary = await findOnPath(name);
      if (binary !== null) {
        const tool = new SevenZipTool({ binary, timeoutMs });
        loggerFor("import.unpack").info("unpack tool resolved", {
          setting: choice,
          tool: tool.id,
          binary,
        });
        return { tool };
      }
    }
    loggerFor("import.unpack").warn("no unpack tool on PATH", {
      setting: choice,
      lookedFor: [...SEVEN_ZIP_BINARIES],
    });
    return { tool: null };
  })();
  return (await cached).tool;
}

/** What diagnostics shows: the setting, the binary it resolved to and its version. */
export async function describeUnpackTool(): Promise<UnpackToolReport> {
  const configured = CONFIG.import.unpackTool.default;
  const tool = await resolveArchiveTool();
  return {
    configured,
    tool: tool === null ? null : tool.id,
    version: tool === null ? null : await tool.version(),
  };
}

/** Test seam: forget the resolved adapter so a different PATH can be observed. */
export function resetArchiveToolCache(): void {
  cached = null;
}
