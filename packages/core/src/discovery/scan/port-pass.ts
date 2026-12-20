/**
 * The port pass: ask a backend about the whole host/port matrix, retry the
 * unknown ports of hosts that answered, and report which hosts were live.
 *
 * The backend seam is in `backends/`; this module owns the sweep's questions to
 * it — one matrix call, the fast retry, and the thorough pass — plus backend
 * selection from the caller or the config.
 */

import { CONFIG } from "../../config/index.js";
import {
  PortScanBackendUnavailableError,
  createConnectBackend,
  createNaabuBackend,
  type PortObservation,
  type PortScanBackend,
} from "../backends/index.js";
import type { ScanOperations } from "../transports.js";
import type { ScanProbe } from "./progress.js";

/** A port scan that runs longer than this is cut off and its report says so. */
const SCAN_DEADLINE_MS = 120_000;

/** The backend the config asks for, unless a caller injected one. */
export function backendFor(options: {
  readonly backend?: PortScanBackend | undefined;
  readonly backendId?: "connect" | "naabu" | undefined;
  readonly scanType?: "connect" | "syn" | undefined;
  readonly operations?: ScanOperations | undefined;
}): PortScanBackend {
  if (options.backend !== undefined) return options.backend;
  const id = options.backendId ?? CONFIG.discovery.backend.default;
  const scanType = options.scanType ?? CONFIG.discovery.scanType.default;
  if (id === "naabu") return createNaabuBackend({ scanType });
  if (scanType === "syn") {
    throw new PortScanBackendUnavailableError(
      "the built-in connect backend cannot do SYN; choose discovery.backend=naabu with CAP_NET_RAW, or scanType=connect",
    );
  }
  return createConnectBackend({
    ...(options.operations?.probeConnect === undefined
      ? {}
      : { connect: options.operations.probeConnect }),
  });
}

/** Everything the port pass needs, with the config defaults already resolved. */
export interface PortPassOptions {
  readonly hosts: readonly string[];
  readonly ports: readonly number[];
  readonly backend: PortScanBackend;
  readonly portTimeoutMs: number;
  readonly retryTimeoutMs: number;
  readonly thorough: boolean;
  readonly signal?: AbortSignal | undefined;
  readonly now: () => number;
  readonly onProbe?: ((probe: ScanProbe) => void) | undefined;
}

/** What the port pass settled: who answered, what is open, and what is unknown. */
export interface PortPassResult {
  readonly openByHost: ReadonlyMap<string, readonly number[]>;
  readonly live: readonly string[];
  readonly silent: readonly string[];
  readonly requested: number;
  readonly reported: number;
  readonly unknownPorts: number;
  readonly portsMs: number;
}

export async function runPortPass(options: PortPassOptions): Promise<PortPassResult> {
  const { hosts, ports, backend, portTimeoutMs, retryTimeoutMs, thorough, signal } = options;
  const now = options.now;

  const openByHost = new Map<string, number[]>();
  const unknownByHost = new Map<string, number[]>();
  /** Hosts that answered at least one port, so a retry has evidence to build on. */
  const answeredHosts = new Set<string>();
  const portsStarted = now();
  let reported = 0;
  let requested = 0;
  let unknownPorts = 0;

  const record = (observation: PortObservation, replaceUnknown: boolean): void => {
    reported += 1;
    const unknown = observation.state === "unknown" || observation.state === "filtered";
    if (unknown) {
      // A retry reports the same unknown it was asked to resolve; it is one
      // port, not two.
      if (!replaceUnknown) {
        unknownPorts += 1;
        const pending = unknownByHost.get(observation.host);
        if (pending === undefined) unknownByHost.set(observation.host, [observation.port]);
        else pending.push(observation.port);
      }
    } else if (replaceUnknown) {
      // A retried port that answered settles the unknown it replaces.
      const pending = unknownByHost.get(observation.host);
      if (pending !== undefined) {
        const at = pending.indexOf(observation.port);
        if (at !== -1) {
          pending.splice(at, 1);
          unknownPorts -= 1;
        }
      }
    }
    if (observation.state === "open") {
      const open = openByHost.get(observation.host);
      if (open === undefined) openByHost.set(observation.host, [observation.port]);
      else if (!open.includes(observation.port)) open.push(observation.port);
    }
    if (!unknown) answeredHosts.add(observation.host);
    options.onProbe?.({
      phase: "ports",
      host: observation.host,
      port: observation.port,
      hostsDone: 0,
      hostsTotal: hosts.length,
      probesDone: reported,
      probesTotal: Math.max(requested, reported),
    });
  };

  // One backend call for the whole matrix, so the backend's own pool spans
  // every host instead of being restarted per host. Every host is asked: there
  // is no cheaper gate that can be trusted to call a device absent.
  requested += hosts.length * ports.length;
  for await (const observation of backend.scan({
    hosts,
    ports,
    timeoutMs: portTimeoutMs,
    deadlineMs: SCAN_DEADLINE_MS,
    ...(signal === undefined ? {} : { signal }),
  })) {
    signal?.throwIfAborted();
    record(observation, false);
  }

  // A dropped SYN is not a closed port. Docker's connection tracking and a
  // busy device's own firewall both drop the occasional handshake from a burst
  // — measured on the owner's NAS, an open 8096 came back `unknown` after
  // 299 ms and answered in 4 ms a moment later — and an unknown port used to be
  // dropped from identification, so the service behind it was never seen. A
  // host that answered something is asked once more about the ports the first
  // pass could not settle. The window stays fast: a genuinely filtered port
  // costs one more timeout and stays unknown, and the thorough pass is still
  // what retries it with the long window.
  const asksAgain: string[] = [];
  const unsettled = new Set<number>();
  for (const [host, unknown] of unknownByHost) {
    if (!answeredHosts.has(host)) continue;
    asksAgain.push(host);
    for (const port of unknown) unsettled.add(port);
  }
  if (asksAgain.length > 0 && unsettled.size > 0) {
    const again = [...unsettled].sort((left, right) => left - right);
    requested += asksAgain.length * again.length;
    for await (const observation of backend.scan({
      hosts: asksAgain,
      ports: again,
      timeoutMs: portTimeoutMs,
      deadlineMs: SCAN_DEADLINE_MS,
      ...(signal === undefined ? {} : { signal }),
    })) {
      signal?.throwIfAborted();
      record(observation, true);
    }
  }

  if (thorough === true) {
    // A host that answered something is worth only its unknown ports: the rest
    // are settled. A host that answered nothing is the one thing a thorough
    // pass exists to check again, so its whole matrix is asked with the long
    // window — an absent host still costs its 16 timeouts, which is why this is
    // an explicit action rather than the default.
    for (const [host, unknown] of unknownByHost) {
      if (!answeredHosts.has(host) || unknown.length === 0) continue;
      requested += unknown.length;
      for await (const observation of backend.scan({
        hosts: [host],
        ports: unknown,
        timeoutMs: retryTimeoutMs,
        deadlineMs: SCAN_DEADLINE_MS,
        ...(signal === undefined ? {} : { signal }),
      })) {
        signal?.throwIfAborted();
        record(observation, true);
      }
    }
    const stillSilent = hosts.filter((host) => !answeredHosts.has(host));
    if (stillSilent.length > 0) {
      requested += stillSilent.length * ports.length;
      for await (const observation of backend.scan({
        hosts: stillSilent,
        ports,
        timeoutMs: retryTimeoutMs,
        deadlineMs: SCAN_DEADLINE_MS,
        ...(signal === undefined ? {} : { signal }),
      })) {
        signal?.throwIfAborted();
        record(observation, true);
      }
    }
  }
  const portsMs = now() - portsStarted;

  // Live means a kernel answered, on any port: an open one or a refusal. A host
  // whose every port stayed unknown is silent, and the report says so instead
  // of calling it empty.
  const live = [...answeredHosts].sort();
  const silent = hosts.filter((host) => !answeredHosts.has(host)).sort();

  return { openByHost, live, silent, requested, reported, unknownPorts, portsMs };
}
