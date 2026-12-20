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

export { scanHost, type ScanOutcome } from "./scan/host.js";
export type { ScanPhase, ScanProbe, ScanProgress } from "./scan/progress.js";
export {
  scanNetwork,
  type ScanNetworkOptions,
  type ScanNetworkResult,
} from "./scan/network.js";
export { runScan, type ScanReport } from "./scan/report.js";
