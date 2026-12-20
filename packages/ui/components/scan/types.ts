import type { StorageCandidate } from "../../lib/types";
import { asRecord } from "../../lib/values";

/** One service the sweep thinks it saw, as `POST /api/setup/scan` reports it. */
export interface ScanCandidate {
  host: string;
  port: number;
  app: string;
  label: string;
  kind: "media-server" | "download-client" | "manager";
  evidence: { app: string; seen: string }[];
  confidence: "confirmed" | "possible";
  /** The path prefix the app was found under, when it is not mounted at the root. */
  basePath?: string;
}

/** A port that answered while no probe could name it: a router, a printer, an admin page. */
export interface ScanAnswer {
  host: string;
  port: number;
  /** The HTTP status, when the answer was HTTP. */
  status?: number | undefined;
  /** The `Server` header when one was sent; a hint, never a name. */
  server?: string | undefined;
}

export interface ScanReport {
  /** The networks the scan touched; older servers omit it. */
  targets?: string[];
  hosts: string[];
  ports: number[];
  candidates: ScanCandidate[];
  /** Ports that answered and named nothing, so a blank result can say why. */
  answers: ScanAnswer[];
  probes: number;
  durationMs: number;
  /** Older servers omit the backend fields; the connect path is the default. */
  backend?: string;
  liveHosts?: string[];
  /** Hosts that answered nothing on any port the sweep checks. */
  silentHosts?: string[];
  requested?: number;
  reported?: number;
  unknownPorts?: number;
  attempted?: number;
  notReported?: number;
  thorough?: boolean;
  phases?: { portsMs: number; identifyMs: number };
  /** The storage pass, when the scan was asked to run it; older servers omit it. */
  storage?: StorageCandidate[];
  storageProbes?: number;
  /**
   * What the scan recorded once it finished, so a client can say what was kept
   * without a second read. `refusals` explains a gap and is bounded. Older
   * servers omit the whole field.
   */
  recorded?: { saved: number; names: string[]; refusals?: string[] };
  hint: string | null;
}

/** What the server said it would do, from the stream's `started` line. */
export interface ScanPlan {
  readonly hosts: number;
  readonly ports: number;
  readonly concurrency: number;
  readonly timeoutMs: number;
  /** The networks the sweep reads; older servers send only `target`. */
  readonly targets?: string[] | undefined;
  readonly backend?: string | undefined;
  readonly scanType?: string | undefined;
  readonly thorough?: boolean | undefined;
  readonly portMs?: number | undefined;
  readonly probes?: number | undefined;
  readonly perHost?: number | undefined;
}

export type ScanStage = "ports" | "identify";

export interface ScanProgress {
  readonly done: number;
  readonly total: number;
  readonly host: string;
  readonly found: number;
  readonly phase?: ScanStage | undefined;
}

/** The host and port being probed right now, from the `probing` line. */
export interface ScanProbe {
  readonly host: string;
  readonly port: number;
  readonly phase?: ScanStage | undefined;
}

export interface ScanStreamLine {
  readonly type: string;
  readonly [key: string]: unknown;
}

/** A streamed line is untrusted JSON; only an object with a type is actionable. */
export function asScanLine(value: unknown): ScanStreamLine | null {
  const record = asRecord(value);
  return record !== null && typeof record.type === "string" ? (record as ScanStreamLine) : null;
}

/** One candidate's row identity: the same app can answer on two addresses. */
export function findingKey(candidate: ScanCandidate): string {
  return `${candidate.host}:${candidate.port}:${candidate.app}`;
}

/** Append what is new, keeping the first occurrence of each key. */
function mergeByKey<T>(
  current: readonly T[],
  next: readonly T[],
  keyOf: (item: T) => string,
): readonly T[] {
  const seen = new Set(current.map(keyOf));
  const out = [...current];
  for (const item of next) {
    const key = keyOf(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/**
 * Keep the live list short; the finished report has every candidate. A finding
 * arrives once per host, so the same service can appear on two lines.
 */
export function mergeCandidates(
  current: readonly ScanCandidate[],
  next: readonly ScanCandidate[],
): readonly ScanCandidate[] {
  return mergeByKey(current, next, findingKey).slice(-50);
}

/** One device, deduped by host: the pass reports a host once. */
export function mergeStorage<T extends { host: string; vendor: string }>(
  current: readonly T[],
  next: readonly T[],
): readonly T[] {
  return mergeByKey(current, next, (device) => `${device.host}:${device.vendor}`);
}

/** A port that answered and named nothing, deduped by address. */
export function mergeAnswers(
  current: readonly ScanAnswer[],
  next: readonly ScanAnswer[],
): readonly ScanAnswer[] {
  return mergeByKey(current, next, (answer) => `${answer.host}:${answer.port}`);
}
