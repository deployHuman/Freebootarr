/**
 * The external backend: ProjectDiscovery's naabu, pinned and invoked as a
 * separate process.
 *
 * naabu is MIT, emits JSON lines, and can report open, closed and filtered
 * ports. It is not a second scan: the caller still owns consent, the private
 * range, liveness, identification and the report. This adapter only turns its
 * stdout into `PortObservation`s.
 *
 * Three measured reasons for the shape below:
 *
 * - `-scan-type s` as a non-root user **silently falls back to CONNECT**. The
 *   adapter checks the capability first and refuses `syn`; it never labels a
 *   connect result as SYN.
 * - `-port-state` reports only hosts that answer. Timed-out hosts and ports are
 *   absent, not `closed`; the caller synthesizes `unknown` from the requested
 *   matrix.
 * - Its own host discovery needs `sudo`, so it is never used. Liveness stays in
 *   `connect.ts`.
 */

import { spawn as nodeSpawn } from "node:child_process";
import { execFile as nodeExecFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { CONFIG } from "../../config/index.js";
import { messageOf } from "../../errors.js";
import { ObservationQueue } from "./queue.js";
import type { PortObservation, PortScanBackend, PortScanRequest, PortState } from "./types.js";

/** The pinned release; `available()` refuses a different one. */
export const NAABU_VERSION = "2.8.0";

const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const MAX_OUTPUT_LINES = 20_000;
const MAX_STDERR_BYTES = 4 * 1024;
const WORKERS = 25;

export interface ExecResult {
  readonly stdout: string;
  readonly stderr: string;
}

/** `execFile` as a promise; injectable so `available()` is testable without a binary. */
export type ExecFileFn = (file: string, args: readonly string[]) => Promise<ExecResult>;

const defaultExecFile: ExecFileFn = (file, args) =>
  new Promise((resolve, reject) => {
    nodeExecFile(
      file,
      [...args],
      { timeout: 5_000, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(error instanceof Error ? error : new Error("naabu could not be started"));
          return;
        }
        resolve({ stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });

export interface NaabuBackendOptions {
  readonly path?: string | undefined;
  readonly scanType?: "connect" | "syn" | undefined;
  readonly rate?: number | undefined;
  readonly retries?: number | undefined;
  readonly workers?: number | undefined;
  readonly spawn?: typeof nodeSpawn | undefined;
  readonly execFile?: ExecFileFn | undefined;
}

class NaabuBackend implements PortScanBackend {
  readonly id = "naabu";
  private readonly path: string;
  private readonly scanType: "connect" | "syn";
  private readonly rate: number;
  private readonly retries: number;
  private readonly workers: number;
  private readonly spawn: typeof nodeSpawn;
  private readonly exec: ExecFileFn;
  private availability: Promise<string | null> | null = null;

  constructor(options: NaabuBackendOptions) {
    this.path = options.path ?? CONFIG.discovery.naabuPath.default;
    this.scanType = options.scanType ?? CONFIG.discovery.scanType.default;
    this.rate = Math.max(1, options.rate ?? CONFIG.discovery.naabuRate.default);
    this.retries = Math.max(0, options.retries ?? CONFIG.discovery.naabuRetries.default);
    this.workers = Math.max(1, options.workers ?? WORKERS);
    this.spawn = options.spawn ?? nodeSpawn;
    this.exec = options.execFile ?? defaultExecFile;
  }

  available(): Promise<string | null> {
    this.availability ??= this.check();
    return this.availability;
  }

  private async check(): Promise<string | null> {
    let version: ExecResult;
    try {
      version = await this.exec(this.path, ["-version"]);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        return `naabu is not installed at ${this.path}; rebuild with WITH_NAABU=1 (the compose file enables it) or use the connect backend.`;
      }
      return `naabu at ${this.path} could not report its version: ${messageOf(error)}`;
    }

    const found = /(\d+\.\d+\.\d+)/.exec(`${version.stdout}\n${version.stderr}`);
    if (found === null) {
      return `naabu at ${this.path} did not report a version; expected ${NAABU_VERSION}.`;
    }
    if (found[1] !== NAABU_VERSION) {
      return `naabu at ${this.path} is ${found[1]}; this build expects ${NAABU_VERSION}. Rebuild the image with WITH_NAABU=1 (the compose file enables it).`;
    }

    if (this.scanType === "connect") return null;
    if (process.geteuid?.() === 0) return null;

    let caps = "";
    try {
      caps = (await this.exec("getcap", [this.path])).stdout;
    } catch {
      // No getcap: the binary may still carry the capability, but this process
      // cannot prove it. Refuse rather than let naabu fall back to CONNECT.
      return rawCapabilitySentence(this.path);
    }
    if (caps.includes("cap_net_raw")) return null;
    return rawCapabilitySentence(this.path);
  }

  scan(request: PortScanRequest): AsyncIterable<PortObservation> {
    return this.run(request);
  }

  private async *run(request: PortScanRequest): AsyncIterable<PortObservation> {
    const unavailable = await this.available();
    if (unavailable !== null) throw new Error(unavailable);

    const directory = await mkdtemp(join(tmpdir(), "freebootarr-naabu-"));
    const hostsFile = join(directory, "hosts.txt");
    const home = join(directory, "home");
    await mkdir(home, { recursive: true });
    await writeFile(hostsFile, `${request.hosts.join("\n")}\n`, { mode: 0o600 });

    const args = [
      "-l",
      hostsFile,
      "-p",
      request.ports.join(","),
      "-scan-type",
      this.scanType === "syn" ? "s" : "c",
      "-json",
      "-silent",
      "-duc",
      "-no-stdin",
      "-nc",
      "-port-state",
      "-timeout",
      `${request.timeoutMs}ms`,
      "-retries",
      String(this.retries),
      "-warm-up-time",
      "0",
      "-rate",
      String(this.rate),
      "-c",
      String(this.workers),
      "-mrt",
      `${Math.max(1, Math.ceil(request.deadlineMs / 1000))}s`,
    ];

    const child = this.spawn(this.path, args, {
      cwd: directory,
      env: { ...process.env, HOME: home },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const queue = new ObservationQueue();
    let stderr = "";

    const onAbort = (): void => {
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 2_000);
      timer.unref();
    };
    request.signal?.addEventListener("abort", onAbort, { once: true });

    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length >= MAX_STDERR_BYTES) return;
      stderr += chunk.toString("utf8").slice(0, MAX_STDERR_BYTES - stderr.length);
    });
    child.once("error", (error) => {
      queue.fail(
        new Error(
          (error as NodeJS.ErrnoException).code === "ENOENT"
            ? `naabu is not installed at ${this.path}; rebuild with WITH_NAABU=1 (the compose file enables it) or use the connect backend.`
            : `naabu could not start: ${error.message}`,
        ),
      );
    });
    const readerDone = (async () => {
      const stdout = child.stdout;
      if (stdout === null) return;
      let bytes = 0;
      let lines = 0;
      const reader = createInterface({ input: stdout, crlfDelay: Infinity });
      for await (const line of reader) {
        bytes += Buffer.byteLength(line, "utf8") + 1;
        lines += 1;
        if (bytes > MAX_OUTPUT_BYTES || lines > MAX_OUTPUT_LINES) {
          child.kill("SIGTERM");
          queue.fail(
            new Error(
              `naabu output exceeded the scan bound (${MAX_OUTPUT_LINES} lines or ${MAX_OUTPUT_BYTES} bytes)`,
            ),
          );
          return;
        }
        const observation = parseLine(line);
        if (observation !== null) queue.push(observation);
      }
    })().catch((error: unknown) => queue.fail(error));

    child.once("close", (code) => {
      request.signal?.removeEventListener("abort", onAbort);
      void readerDone.then(() => {
        if (request.signal?.aborted === true) {
          queue.fail(
            request.signal.reason ?? new DOMException("This operation was aborted", "AbortError"),
          );
          return;
        }
        if (code !== 0) {
          queue.fail(
            new Error(`naabu exited with code ${code ?? "unknown"}${stderr.trim() === "" ? "" : `: ${stderr.trim()}`}`),
          );
          return;
        }
        queue.close();
      });
    });

    try {
      yield* queue;
    } finally {
      request.signal?.removeEventListener("abort", onAbort);
      child.kill("SIGTERM");
      await rm(directory, { recursive: true, force: true });
    }
  }
}

function rawCapabilitySentence(path: string): string {
  return (
    `raw SYN needs CAP_NET_RAW on ${path}; run "setcap cap_net_raw+ep ${path}" and add ` +
    `NET_RAW to the container, or use scanType "connect".`
  );
}

/** One naabu JSON line, or null for a line that is not a port observation. */
export function parseNaabuLine(line: string): PortObservation | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const host =
    typeof record.ip === "string"
      ? record.ip
      : typeof record.host === "string"
        ? record.host
        : null;
  const port =
    typeof record.port === "number" ? record.port : Number.parseInt(String(record.port), 10);
  if (host === null || !Number.isInteger(port) || port < 1 || port > 65_535) return null;
  const raw = typeof record.state === "string" ? record.state : "open";
  const state: PortState =
    raw === "open" || raw === "closed" || raw === "filtered" || raw === "unknown"
      ? raw
      : "unknown";
  const detail = typeof record.detail === "string" ? record.detail : undefined;
  return { host, port, state, ...(detail === undefined ? {} : { detail }) };
}

const parseLine = parseNaabuLine;

export function createNaabuBackend(options: NaabuBackendOptions = {}): PortScanBackend {
  return new NaabuBackend(options);
}
