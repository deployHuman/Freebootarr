/**
 * Turning probe observations into rows: one home for evidence dedupe,
 * confidence, the unnamed answer and candidate assembly.
 *
 * A port settles nothing. `probe.ts` gathers evidence per port and `host.ts`
 * merges it per host, so the rules that decide "the same signal twice is one
 * signal" and "one confirm or two hints confirms" live here rather than in
 * either caller.
 */

import { labelFor } from "../catalogue.js";
import type {
  AppProbe,
  DiscoveryAnswer,
  DiscoveryCandidate,
  Evidence,
  ProbeObservation,
} from "../types.js";

/** One app's evidence gathered so far, with the probe and port that named it. */
export interface AppFinding {
  readonly probe: AppProbe;
  readonly port: number;
  readonly evidence: Evidence[];
}

/** Add an evidence once: the same sentence twice is one signal, not two. */
export function addEvidence(into: Evidence[], candidate: Evidence | null): void {
  if (candidate === null) return;
  if (into.some((entry) => entry.seen === candidate.seen)) return;
  into.push(candidate);
}

/** One confirming fingerprint, or two independent hints. A port settles nothing. */
export function confidenceOf(evidence: readonly Evidence[]): "confirmed" | "possible" {
  const confirmed = evidence.some((entry) => entry.strength === "confirm");
  const hints = evidence.filter((entry) => entry.strength === "hint").length;
  return confirmed || hints >= 2 ? "confirmed" : "possible";
}

/** One port that answered and named nothing, in the shape a report carries. */
export function answerOf(host: string, port: number, observation: ProbeObservation): DiscoveryAnswer {
  return {
    host,
    port,
    ...(observation.status === undefined ? {} : { status: observation.status }),
    ...(observation.headers?.server === undefined ? {} : { server: observation.headers.server }),
  };
}

/** One host-level candidate from everything an app's probes named. */
export function candidateOf(host: string, app: string, found: AppFinding): DiscoveryCandidate {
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
}
