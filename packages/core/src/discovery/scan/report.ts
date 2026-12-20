/**
 * The caller-facing entry point: resolve the targets, run the network sweep
 * and assemble the report.
 *
 * `runScan` is the one function a caller should use when it wants the whole
 * audit trail; `scanNetwork` is the sweep underneath it.
 */

import type { StorageCandidate, StorageScanOperations } from "../../storage/scan.js";
import type { PortScanBackend } from "../backends/index.js";
import { PROBE_PORTS } from "../catalogue.js";
import type { ScanOperations } from "../transports.js";
import type { DiscoveryAnswer, DiscoveryCandidate } from "../types.js";
import { resolveScanAddresses } from "./address.js";
import { scanNetwork } from "./network.js";
import { backendFor } from "./port-pass.js";
import type { ScanProbe, ScanProgress } from "./progress.js";

export interface ScanReport {
  /** The networks the scan touched, in the order the caller named them. */
  readonly targets: readonly string[];
  /** The hosts the scan touched, so a report says what it did and not only what it found. */
  readonly hosts: readonly string[];
  readonly ports: readonly number[];
  readonly candidates: readonly DiscoveryCandidate[];
  /** Ports that answered but named no product: routers, printers, dashboards. */
  readonly answers: readonly DiscoveryAnswer[];
  /**
   * How many port probes were sent — one per host and port, even where a probe
   * asks the same port twice for two API versions. The HTTP route's e2e asserts
   * this product, so it is a contract rather than a display detail. It stays
   * **app-only**: the storage pass counts itself in `storageProbes`.
   */
  readonly probes: number;
  /**
   * The storage devices the optional pass named. Present only when the caller
   * asked for `includeStorage`; an empty list then means the pass ran and found
   * nothing.
   */
  readonly storage?: readonly StorageCandidate[];
  /** The probes the storage pass sent; present under the same condition. */
  readonly storageProbes?: number;
  readonly durationMs: number;
  readonly backend: string;
  readonly liveHosts: readonly string[];
  readonly silentHosts: readonly string[];
  readonly requested: number;
  readonly reported: number;
  readonly unknownPorts: number;
  readonly attempted: number;
  readonly notReported: number;
  readonly thorough: boolean;
  readonly phases: {
    readonly portsMs: number;
    readonly identifyMs: number;
  };
}

/** A scan that cannot be widened by its caller. */
export async function runScan(
  target: string | readonly string[],
  options: {
    readonly timeoutMs?: number;
    readonly portTimeoutMs?: number;
    readonly operations?: ScanOperations;
    readonly now?: () => number;
    readonly hosts?: readonly string[];
    readonly signal?: AbortSignal;
    readonly onProgress?: (progress: ScanProgress) => void;
    readonly onProbe?: (probe: ScanProbe) => void;
    readonly backend?: PortScanBackend;
    readonly backendId?: "connect" | "naabu";
    readonly scanType?: "connect" | "syn";
    readonly thorough?: boolean;
    /** Run the storage pass in the same sweep, after each host's app probes. */
    readonly includeStorage?: boolean;
    /** Injected storage probes, for a test or a caller with recorded answers. */
    readonly storageOperations?: StorageScanOperations;
  } = {},
): Promise<ScanReport> {
  options.signal?.throwIfAborted();
  const now = options.now ?? Date.now;
  const started = now();
  const { targets, hosts } = resolveScanAddresses(target, options.hosts);

  const backend = backendFor(options);
  const found = await scanNetwork(hosts, {
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    ...(options.portTimeoutMs === undefined ? {} : { portTimeoutMs: options.portTimeoutMs }),
    ...(options.operations === undefined ? {} : { operations: options.operations }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.thorough === undefined ? {} : { thorough: options.thorough }),
    ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
    ...(options.onProbe === undefined ? {} : { onProbe: options.onProbe }),
    ...(options.includeStorage === undefined ? {} : { includeStorage: options.includeStorage }),
    ...(options.storageOperations === undefined
      ? {}
      : { storageOperations: options.storageOperations }),
    backend,
  });
  options.signal?.throwIfAborted();
  return {
    targets,
    hosts,
    ports: PROBE_PORTS,
    candidates: found.candidates,
    answers: found.answers,
    probes: hosts.length * PROBE_PORTS.length,
    ...(options.includeStorage === true
      ? { storage: found.storage, storageProbes: found.storageProbes }
      : {}),
    durationMs: now() - started,
    backend: found.backend,
    liveHosts: found.liveHosts,
    silentHosts: found.silentHosts,
    requested: found.requested,
    reported: found.reported,
    unknownPorts: found.unknownPorts,
    attempted: found.attempted,
    notReported: Math.max(0, found.requested - found.reported),
    thorough: options.thorough === true,
    phases: found.phases,
  };
}
