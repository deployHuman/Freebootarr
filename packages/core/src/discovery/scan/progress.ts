/**
 * The progress contract a sweep emits: which phase it is in, which host and
 * port it is touching, and what a finished host answered.
 *
 * Shared by the port pass and the identify pass so a caller's progress and
 * probe callbacks see one shape across both halves of the sweep.
 */

import type { StorageCandidate } from "../../storage/scan.js";
import type { DiscoveryAnswer, DiscoveryCandidate } from "../types.js";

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
