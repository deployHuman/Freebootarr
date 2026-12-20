/**
 * The sweep: probe each host in a range, with the catalogue deciding what to send
 * and what counts as an identification.
 *
 * Sequential within a host on purpose; the parallel budget is across hosts, where
 * `discovery.concurrency` bounds it. A port is a hint for which probe to send and
 * never evidence of what answered — a row exists only where a probe identified a
 * product, and a port that answered while nothing named it is one `answer`.
 *
 * Target parsing lives in `target.ts`, the HTTP and SCGI transports in
 * `transports.ts`; this module is the policy between them: consent bounds,
 * progress, cancellation, evidence and confidence.
 */

import { CONFIG } from "../config/index.js";
import {
  PortScanBackendUnavailableError,
  createConnectBackend,
  createNaabuBackend,
  defaultPortConnect,
  runPool,
  type PortScanBackend,
} from "./backends/index.js";
import { PROBE_PORTS, labelFor, probesForPort } from "./catalogue.js";
import { scanHostsForTargets } from "./target.js";
import { probeScgi, defaultProbeHttp, type ScanOperations } from "./transports.js";
import {
  scanStorageHost,
  type StorageCandidate,
  type StorageScanOperations,
} from "../storage/scan.js";
import type {
  AppProbe,
  DiscoveryAnswer,
  DiscoveryCandidate,
  Evidence,
  ProbeObservation,
  ProbeRequest,
} from "./types.js";

/**
 * Whether a request is worth repeating under the app's own name.
 *
 * A service behind a prefix (`/sabnzbd`, `/sonarr`) answers the root with a 404
 * or a redirect; anything else — a refusal, a 400, a body we could not read —
 * is not a suggestion that the app lives one directory down.
 */
function mayBePrefixed(probe: AppProbe, observation: ProbeObservation, path: string): boolean {
  if (probe.transport !== "http" || !observation.open) return false;
  if (path === `/${probe.id}` || path.startsWith(`/${probe.id}/`)) return false;
  const status = observation.status;
  return status === 404 || (status !== undefined && status >= 300 && status < 400);
}

/** What one port's probes found: the evidence they named, and the first answer. */
interface PortOutcome {
  readonly evidence: readonly Evidence[];
  readonly answer: ProbeObservation | null;
}

/** Add an evidence once: the same sentence twice is one signal, not two. */
function addEvidence(into: Evidence[], candidate: Evidence | null): void {
  if (candidate === null) return;
  if (into.some((entry) => entry.seen === candidate.seen)) return;
  into.push(candidate);
}

/** One confirming fingerprint, or two independent hints. A port settles nothing. */
function confidenceOf(evidence: readonly Evidence[]): "confirmed" | "possible" {
  const confirmed = evidence.some((entry) => entry.strength === "confirm");
  const hints = evidence.filter((entry) => entry.strength === "hint").length;
  return confirmed || hints >= 2 ? "confirmed" : "possible";
}

/** The requests a probe makes, with the probe's own verb and body as defaults. */
function requestsOf(probe: AppProbe): ProbeRequest[] {
  return (probe.paths ?? [probe.path]).map((entry) =>
    typeof entry === "string"
      ? {
          path: entry,
          ...(probe.verb === undefined ? {} : { verb: probe.verb }),
          ...(probe.body === undefined ? {} : { body: probe.body }),
        }
      : entry,
  );
}

/** Everything a port's probes need from outside, resolved once per host. */
interface ProbeContext {
  readonly scheme: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal | undefined;
  readonly http: NonNullable<ScanOperations["probeHttp"]>;
  readonly scgi: NonNullable<ScanOperations["probeScgi"]>;
}

/**
 * Run one probe at one port: its requests, the single prefixed retry, and the
 * evidence they named. The first answer is kept, so a port nothing identified
 * can still be reported as one unnamed answer.
 */
async function probePort(
  host: string,
  port: number,
  probe: AppProbe,
  context: ProbeContext,
): Promise<PortOutcome> {
  let answer: ProbeObservation | null = null;

  const observe = async (request: ProbeRequest): Promise<ProbeObservation> => {
    context.signal?.throwIfAborted();
    return probe.transport === "scgi"
      ? context.scgi(host, port, request.path, context.timeoutMs, context.signal)
      : context.http(
          `${context.scheme}://${host}:${port}${request.path}`,
          context.timeoutMs,
          context.signal,
          {
            method: request.verb ?? "GET",
            ...(request.body === undefined ? {} : { body: request.body }),
          },
        );
  };

  const identify = (observation: ProbeObservation): Evidence | null => {
    // A redirect is a pointer, not a page. Its body is the redirect target
    // text, which reflects the path we asked for — a page that echoed
    // `/qbittorrent` would otherwise "name" qBittorrent. The status is still
    // useful: it is what sends the sweep to the prefixed retry below.
    if (isRedirect(observation)) return null;
    try {
      return probe.identify(observation);
    } catch {
      // A stranger's server may answer anything; a malformed body is "not this
      // app", never the end of a scan.
      return null;
    }
  };

  const send = async (
    request: ProbeRequest,
  ): Promise<{ observation: ProbeObservation; found: Evidence | null }> => {
    const observation = await observe(request);
    return { observation, found: identify(observation) };
  };

  const evidence: Evidence[] = [];
  for (const request of requestsOf(probe)) {
    const first = await send(request);
    if (first.observation.open && answer === null) answer = first.observation;
    if (first.found !== null) {
      addEvidence(evidence, first.found);
      continue;
    }
    // A service installed under its own name answers the root with a 404 or a
    // redirect: SABnzbd at `/sabnzbd`, Sonarr at `/sonarr`. One retry under
    // `/<id>` finds it — and only then, so a closed port and a router's 400 cost
    // nothing extra.
    if (!mayBePrefixed(probe, first.observation, request.path)) continue;
    const under = await send({ ...request, path: `/${probe.id}${request.path}` });
    if (under.observation.open && answer === null) answer = under.observation;
    if (under.found === null) continue;
    // The path we chose carries the app's own name, so a page that echoes the
    // URL would "name" every app in turn. Ask for a control path that carries
    // no app name; if the two answers differ only where their tokens appear,
    // this is a reflection and not the app.
    const control = await observe({ ...request, path: `/${ECHO_CONTROL}${request.path}` });
    if (isEcho(under.observation, control, probe.id, ECHO_CONTROL)) continue;
    addEvidence(evidence, {
      ...under.found,
      seen: `${under.found.seen} (under /${probe.id})`,
      basePath: `/${probe.id}`,
    });
  }
  return { evidence, answer };
}

/** A path segment that is not an app id, used to prove a prefixed hit is not an echo. */
const ECHO_CONTROL = "freebootarr-echo-probe";

function isRedirect(observation: ProbeObservation): boolean {
  const status = observation.status;
  return status !== undefined && status >= 300 && status < 400;
}

/** Whether two answers differ only where their own path token appears. */
function isEcho(
  probed: ProbeObservation,
  control: ProbeObservation,
  probeToken: string,
  controlToken: string,
): boolean {
  if (probed.status !== control.status) return false;
  const normalise = (value: string | undefined, token: string): string => {
    let out = (value ?? "").toLowerCase();
    for (const form of [token, encodeURIComponent(token)]) {
      out = out.split(form.toLowerCase()).join("<echo>");
    }
    return out;
  };
  return (
    normalise(probed.body, probeToken) === normalise(control.body, controlToken) &&
    normalise(probed.headers?.location, probeToken) ===
      normalise(control.headers?.location, controlToken)
  );
}

/** One port that answered and named nothing, in the shape a report carries. */
function answerOf(host: string, port: number, observation: ProbeObservation): DiscoveryAnswer {
  return {
    host,
    port,
    ...(observation.status === undefined ? {} : { status: observation.status }),
    ...(observation.headers?.server === undefined ? {} : { server: observation.headers.server }),
  };
}

/** What one host answered: the products it named, and the ports nothing named. */
export interface ScanOutcome {
  readonly candidates: readonly DiscoveryCandidate[];
  readonly answers: readonly DiscoveryAnswer[];
}

/**
 * Probe one host: every catalogue port, every probe that would use it.
 *
 * Sequential within a host on purpose. Parallel fan-out belongs across *hosts*,
 * where it is bounded by `discovery.concurrency`; fanning out inside one host
 * would send three requests to 8080 at once, which is the shape of a DoS rather
 * than a discovery.
 */
export async function scanHost(
  host: string,
  options: {
    readonly ports?: readonly number[];
    readonly timeoutMs?: number;
    readonly operations?: ScanOperations;
    readonly basePath?: string;
    readonly signal?: AbortSignal;
    /** Called before a port's probes start, so a UI can name the current target. */
    readonly onProbe?: (port: number) => void;
  } = {},
): Promise<ScanOutcome> {
  const { signal } = options;
  signal?.throwIfAborted();
  const context: ProbeContext = {
    scheme: options.basePath === "https" ? "https" : "http",
    timeoutMs: options.timeoutMs ?? CONFIG.discovery.timeoutMs.default,
    ...(signal === undefined ? {} : { signal }),
    http: options.operations?.probeHttp ?? defaultProbeHttp,
    scgi: options.operations?.probeScgi ?? probeScgi,
  };

  const byApp = new Map<string, { probe: AppProbe; port: number; evidence: Evidence[] }>();
  const answers: DiscoveryAnswer[] = [];

  const perPort = Math.max(1, CONFIG.discovery.perHost.default);
  for (const port of options.ports ?? PROBE_PORTS) {
    signal?.throwIfAborted();
    options.onProbe?.(port);
    // The probes sharing a port run together under a small bound: 8080 carries
    // three, and a port that accepts a connection but never answers would
    // otherwise cost one timeout per probe. The outcomes are consumed in the
    // catalogue's order, so the answer and the evidence stay deterministic.
    const probes = probesForPort(port);
    const outcomes: PortOutcome[] = new Array<PortOutcome>(probes.length);
    let index = 0;
    await Promise.all(
      Array.from({ length: Math.min(perPort, probes.length) }, async () => {
        for (;;) {
          const current = index;
          index += 1;
          const probe = probes[current];
          if (probe === undefined) return;
          outcomes[current] = await probePort(host, port, probe, context);
        }
      }),
    );

    // One answer per port: a port that four probes share is still one address,
    // not four rows.
    let answer: ProbeObservation | null = null;
    let named = false;
    for (let at = 0; at < probes.length; at += 1) {
      const probe = probes[at];
      const outcome = outcomes[at];
      if (probe === undefined || outcome === undefined) continue;
      if (outcome.answer !== null && answer === null) answer = outcome.answer;
      if (outcome.evidence.length === 0) continue;
      named = true;
      for (const signal of outcome.evidence) {
        const existing = byApp.get(signal.app);
        if (existing === undefined) {
          byApp.set(signal.app, { probe, port, evidence: [signal] });
        } else {
          addEvidence(existing.evidence, signal);
        }
      }
    }
    if (!named && answer !== null) answers.push(answerOf(host, port, answer));
  }

  return {
    candidates: [...byApp.entries()].map(([app, found]) => {
      const prefixed = found.evidence.find((entry) => entry.basePath !== undefined);
      return {
        host,
        port: found.port,
        app,
        label: labelFor(found.probe, app),
        kind: found.probe.kind,
        evidence: found.evidence,
        confidence: confidenceOf(found.evidence),
        ...(prefixed?.basePath === undefined ? {} : { basePath: prefixed.basePath }),
      };
    }),
    answers,
  };
}

/** One phase of the sweep. */
export type ScanPhase = "ports" | "identify";

/** One port a worker is checking or identifying right now. */
export interface ScanProbe {
  /** The phase that emitted this; older callers can treat it as `ports`. */
  readonly phase?: ScanPhase | undefined;
  readonly hostsDone?: number | undefined;
  readonly hostsTotal?: number | undefined;
  readonly probesDone?: number | undefined;
  readonly probesTotal?: number | undefined;
  readonly host: string;
  readonly port: number;
}

/** One host finished: what it answered and how far the sweep has got. */
export interface ScanProgress {
  readonly phase?: ScanPhase | undefined;
  readonly hostsDone: number;
  readonly hostsTotal: number;
  /** The host that just finished, not the one being probed next. */
  readonly host: string;
  /** What that host identified; empty is a result, not a missing tick. */
  readonly found: readonly DiscoveryCandidate[];
  /** Ports it answered on that no probe could name, so a blank host is explained. */
  readonly answers: readonly DiscoveryAnswer[];
  /**
   * The storage devices this host named, when the caller asked for the storage
   * pass. Absent means the pass did not run, not that it found nothing.
   */
  readonly storage?: readonly StorageCandidate[];
}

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

/** A port scan that runs longer than this is cut off and its report says so. */
const SCAN_DEADLINE_MS = 120_000;

/** The backend the config asks for, unless a caller injected one. */
function backendFor(options: {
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

  const openByHost = new Map<string, number[]>();
  const unknownByHost = new Map<string, number[]>();
  /** Hosts that answered at least one port, so a retry has evidence to build on. */
  const answeredHosts = new Set<string>();
  const portsStarted = now();
  let reported = 0;
  let requested = 0;
  let unknownPorts = 0;

  const record = (observation: { host: string; port: number; state: string }, replaceUnknown: boolean): void => {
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
    timeoutMs: portTimeout,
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
      timeoutMs: portTimeout,
      deadlineMs: SCAN_DEADLINE_MS,
      ...(signal === undefined ? {} : { signal }),
    })) {
      signal?.throwIfAborted();
      record(observation, true);
    }
  }

  if (options.thorough === true) {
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
        timeoutMs: retryTimeout,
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
        timeoutMs: retryTimeout,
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
  const targets = typeof target === "string" ? [target] : [...target];
  const hosts = options.hosts ?? scanHostsForTargets(targets);
  const cap = CONFIG.discovery.maxHosts.default * CONFIG.discovery.maxTargets.default;
  if (hosts.length > cap) {
    throw new RangeError(`a scan covers at most ${cap} hosts; ${hosts.length} were asked for`);
  }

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
