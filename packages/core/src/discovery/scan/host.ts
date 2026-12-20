/**
 * One host's sweep: every catalogue port, every probe that would use it.
 *
 * Sequential within a host on purpose. Parallel fan-out belongs across *hosts*,
 * where it is bounded by `discovery.concurrency`.
 */

import { CONFIG } from "../../config/index.js";
import { PROBE_PORTS, probesForPort } from "../catalogue.js";
import { defaultProbeHttp, probeScgi, type ScanOperations } from "../transports.js";
import type { DiscoveryAnswer, DiscoveryCandidate, ProbeObservation } from "../types.js";
import { answerOf, candidateOf, type AppFinding, addEvidence } from "./classify.js";
import { probePort, type PortOutcome, type ProbeContext } from "./probe.js";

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

  const byApp = new Map<string, AppFinding>();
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
    candidates: [...byApp.entries()].map(([app, found]) => candidateOf(host, app, found)),
    answers,
  };
}
