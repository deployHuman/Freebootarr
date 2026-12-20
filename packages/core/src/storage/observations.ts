/**
 * What one storage probe saw, in the same shape for every transport.
 *
 * `open` is a refusal flag, never an error channel: a closed port, a timeout and
 * a stranger's garbage all resolve an observation, because the scan reports what
 * the host said rather than failing as a whole. `failure` keeps the socket's own
 * word for it, and `detail` is one short human sentence with no secret in it.
 */

export interface StorageObservation {
  readonly open: boolean;
  readonly failure?: string | undefined; // socket code: ECONNREFUSED, timeout, …
  readonly detail?: string | undefined; // short, human, never a secret
}

export interface TlsObservation extends StorageObservation {
  readonly subject?: string | undefined;
  readonly issuer?: string | undefined;
}

export interface NbstatObservation extends StorageObservation {
  readonly names: readonly { readonly name: string; readonly suffix: number; readonly group: boolean }[];
}

export interface MdnsObservation extends StorageObservation {
  readonly services: readonly string[];
  readonly hostname?: string | undefined;
  readonly addresses: readonly string[];
}

export interface NfsExport {
  readonly path: string;
  readonly clients: readonly string[];
}

export interface NfsObservation extends StorageObservation {
  readonly exports: readonly NfsExport[];
}

export interface SmbNegotiateObservation extends StorageObservation {
  readonly dialect?: string | undefined;
  readonly serverGuid?: string | undefined;
}

export interface HttpObservation extends StorageObservation {
  readonly status?: number | undefined;
  readonly body?: string | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
}
