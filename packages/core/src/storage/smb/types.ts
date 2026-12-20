/**
 * The share shapes the SMB exchange returns.
 *
 * Kept apart from the wire decoders so the DCE/RPC layer and the entry point
 * share one definition without importing each other.
 */

/** One share as `NetrShareEnum` reports it, after IPC$/printers are dropped. */
export interface SmbShare {
  readonly name: string;
  readonly comment?: string;
  readonly disk: boolean;
  readonly readOnly?: boolean;
}

/** What one anonymous share list attempt produced. */
export interface SmbSharesObservation {
  readonly open: boolean;
  readonly shares: readonly SmbShare[];
  readonly failure?: string;
  readonly detail?: string;
}
