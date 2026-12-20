/**
 * The port-state seam.
 *
 * A backend answers one question — “what is the state of this host and port?” —
 * and nothing else. Consent, the private-only guard, host liveness, product
 * identification, progress and the report stay in `scan.ts`. That split is what
 * lets the built-in connect scan and an external scanner be swapped without
 * changing what a scan is allowed to touch or what a row means.
 */

/** What a backend may say about one host and port. */
export type PortState = "open" | "closed" | "filtered" | "unknown";

/** One port's state, as the sweep records it. */
export interface PortObservation {
  readonly host: string;
  readonly port: number;
  readonly state: PortState;
  /** The backend's own word for the state, when it has one worth keeping. */
  readonly detail?: string | undefined;
}

/** Exactly what a backend is allowed to scan; the caller already bounded it. */
export interface PortScanRequest {
  /** Expanded, private-checked and capped by `target.ts`. Never a raw range. */
  readonly hosts: readonly string[];
  /** The catalogue's ports. A backend may not add its own. */
  readonly ports: readonly number[];
  readonly timeoutMs: number;
  /** A hard ceiling; a backend that cannot stop itself is killed by the caller. */
  readonly deadlineMs: number;
  readonly signal?: AbortSignal | undefined;
}

/** A backend that reports port states. */
export interface PortScanBackend {
  /** Stable id for the report: `connect`, `naabu`, … */
  readonly id: string;
  /**
   * A sentence when this backend cannot run in this process, or null when it
   * can. Checked before the first probe, so a missing binary is a refusal
   * rather than a scan that finds nothing.
   */
  available(): Promise<string | null>;
  /** Observations as they arrive, so identification can start on the first open port. */
  scan(request: PortScanRequest): AsyncIterable<PortObservation>;
}

/** A backend is present but cannot run here; the message is safe to show. */
export class PortScanBackendUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PortScanBackendUnavailableError";
  }
}
