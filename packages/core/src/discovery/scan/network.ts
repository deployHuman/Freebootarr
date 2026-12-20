/**
 * The whole network sweep: the port pass, then identification of only the hosts
 * that answered, bounded across hosts by `discovery.concurrency`.
 *
 * The port pass itself lives in `port-pass.ts` and per-host probing in
 * `host.ts`; this module owns their ordering, the storage pass alongside each
 * host's app probes, progress and the aggregate result.
 */

import { CONFIG } from "../../config/index.js";
import {
  PortScanBackendUnavailableError,
  createConnectBackend,
  defaultPortConnect,
  runPool,
  type PortScanBackend,
} from "../backends/index.js";
import { PROBE_PORTS } from "../catalogue.js";
import {
  scanStorageHost,
  type StorageCandidate,
  type StorageScanOperations,
} from "../../storage/scan.js";
import type { ScanOperations } from "../transports.js";
import type { DiscoveryAnswer, DiscoveryCandidate } from "../types.js";
import { scanHost, type ScanOutcome } from "./host.js";
import { runPortPass } from "./port-pass.js";
import type { ScanProbe, ScanProgress } from "./progress.js";

/** The whole sweep's result: the candidates and the audit trail. */
export interface ScanNetworkResult extends ScanOutcome {
  readonly liveHosts: readonly string[];
  readonly silentHosts: readonly string[];
  readonly backend: string;
  /** Host/port checks the backend was asked to make. */
  readonly requested: number;
  /** Observations the backend actually returned. */
  readonly reported: number;
  /** Ports whose state stayed unknown: filtered, or silent within the window. */
  readonly unknownPorts: number;
  readonly attempted: number;
  readonly phases: {
    readonly portsMs: number;
    readonly identifyMs: number;
  };
  /** Devices the optional storage pass named; empty when it did not run. */
  readonly storage: readonly StorageCandidate[];
  /** Probes the storage pass sent; zero when it did not run. */
  readonly storageProbes: number;
}

export interface ScanNetworkOptions {
  readonly timeoutMs?: number;
  readonly portTimeoutMs?: number;
  readonly operations?: ScanOperations;
  readonly signal?: AbortSignal;
  readonly backend?: PortScanBackend | undefined;
  readonly thorough?: boolean | undefined;
  readonly now?: (() => number) | undefined;
  readonly onProgress?: ((progress: ScanProgress) => void) | undefined;
  readonly onProbe?: ((probe: ScanProbe) => void) | undefined;
  /**
   * Run the storage pass alongside each host's app probes, in the same worker
   * under the same signal. Off by default: the app sweep's cost and its `probes`
   * count stay exactly what they were unless the caller asks for the second
   * half.
   */
  readonly includeStorage?: boolean | undefined;
  /** Injected storage probes, so a test reads fixtures instead of the LAN. */
  readonly storageOperations?: StorageScanOperations | undefined;
}

/**
 * The whole sweep: one port pass, then identification of only the ports that
 * answered.
 *
 * There used to be a separate liveness gate of two TCP sentinels in front of
 * this, so an absent host cost 2 connects instead of 16. It could not be made
 * honest: a host whose firewall drops the sentinels is still serving Jellyfin,
 * and widening the sentinels to every catalogue port made the gate the port
 * pass — measured on the owner's LAN, 254 hosts at 128 in flight either way,
 * 17 s both, but the gate sent twice the packets and could call a whole host
 * silent on one unlucky burst. So the port pass **is** the gate: a host that
 * answers nothing on any port is silent, and a host that answers something is
 * scanned and identified.
 *
 * The backend never sees a target it can widen: `hosts` arrives already
 * private-checked, expanded and capped. A silent host is not an empty host; it
 * is in `silentHosts`, and the thorough pass asks it again with the longer
 * window.
 */
export async function scanNetwork(
  hosts: readonly string[],
  options: ScanNetworkOptions = {},
): Promise<ScanNetworkResult> {
  const { signal } = options;
  signal?.throwIfAborted();
  const now = options.now ?? Date.now;
  const ports = PROBE_PORTS;
  const connect = options.operations?.probeConnect ?? defaultPortConnect;

  // A backend that cannot run here is a refusal before the first packet: an
  // unavailable naabu must not cost the network a port pass.
  const backend = options.backend ?? createConnectBackend({ connect });
  const unavailable = await backend.available();
  if (unavailable !== null) throw new PortScanBackendUnavailableError(unavailable);

  const portTimeout = options.portTimeoutMs ?? CONFIG.discovery.portMs.default;
  const retryTimeout = options.timeoutMs ?? CONFIG.discovery.timeoutMs.default;

  const pass = await runPortPass({
    hosts,
    ports,
    backend,
    portTimeoutMs: portTimeout,
    retryTimeoutMs: retryTimeout,
    thorough: options.thorough === true,
    ...(signal === undefined ? {} : { signal }),
    now,
    ...(options.onProbe === undefined ? {} : { onProbe: options.onProbe }),
  });
  const { openByHost, live, silent, requested, reported, unknownPorts, portsMs } = pass;

  const found: DiscoveryCandidate[] = [];
  const answers: DiscoveryAnswer[] = [];
  const storage: StorageCandidate[] = [];
  let storageProbes = 0;
  const identifyHosts = live;
  const identifyStarted = now();
  let done = 0;
  await runPool(
    identifyHosts,
    Math.max(1, CONFIG.discovery.concurrency.default),
    async (host) => {
      signal?.throwIfAborted();
      const openPorts = [...(openByHost.get(host) ?? [])].sort((left, right) => left - right);
      // The storage probes start before the app probes rather than after them.
      // They are an independent question about the same host, and running them
      // in series made every host's *app* findings wait for a certificate and a
      // share list — the whole sweep slowed down by work nobody was waiting to
      // see. Started here, the two overlap and the app result is reported the
      // moment it exists.
      const storagePass =
        options.includeStorage === true
          ? scanStorageHost(host, {
              ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
              ...(options.storageOperations === undefined
                ? {}
                : { operations: options.storageOperations }),
              ...(signal === undefined ? {} : { signal }),
            })
          : null;
      let outcome;
      try {
        outcome =
          openPorts.length === 0
            ? { candidates: [] as DiscoveryCandidate[], answers: [] as DiscoveryAnswer[] }
            : await scanHost(host, {
                ports: openPorts,
                ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
                ...(options.operations === undefined ? {} : { operations: options.operations }),
                ...(signal === undefined ? {} : { signal }),
                ...(options.onProbe === undefined
                  ? {}
                  : {
                      onProbe: (port: number) => {
                        options.onProbe?.({
                          phase: "identify",
                          host,
                          port,
                          hostsDone: done,
                          hostsTotal: identifyHosts.length,
                        });
                      },
                    }),
              });
      } catch (failure) {
        // A failed app probe must not leave the storage promise unobserved.
        await storagePass?.catch(() => undefined);
        throw failure;
      }
      found.push(...outcome.candidates);
      answers.push(...outcome.answers);

      // The app findings go out first, carrying no storage: the bar can reach
      // the last host before the devices are named, which is honest — the sweep
      // asked one question and answered it.
      done += 1;
      options.onProgress?.({
        phase: "identify",
        hostsDone: done,
        hostsTotal: identifyHosts.length,
        host,
        found: outcome.candidates,
        answers: outcome.answers,
      });

      // The storage pass is a device row, not a port row, so a host whose app
      // ports were silent still gets its look. Its result is a second tick for
      // the same host, with no candidates of its own.
      if (storagePass === null) return;
      const storageOutcome = await storagePass;
      storage.push(...storageOutcome.candidates);
      storageProbes += storageOutcome.probes;
      options.onProgress?.({
        phase: "identify",
        hostsDone: done,
        hostsTotal: identifyHosts.length,
        host,
        found: [],
        answers: [],
        storage: storageOutcome.candidates,
      });
    },
  );
  const identifyMs = now() - identifyStarted;
  signal?.throwIfAborted();

  return {
    candidates: found.sort((left, right) => left.host.localeCompare(right.host)),
    answers: answers.sort((left, right) => left.host.localeCompare(right.host)),
    storage: storage.sort((left, right) => left.host.localeCompare(right.host)),
    storageProbes,
    liveHosts: live,
    silentHosts: silent,
    backend: backend.id,
    requested,
    reported,
    unknownPorts,
    attempted: requested,
    phases: { portsMs, identifyMs },
  };
}
