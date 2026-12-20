/**
 * The storage pass: one host, a bounded set of unauthenticated probes, at most
 * one row.
 *
 * The app sweep's rule is kept — a port that answered is a hint and a row needs
 * evidence — with one twist the plan names: a row is a **device**, not a port.
 * So every probe's evidence merges into one candidate per host, and a host that
 * nothing named becomes one `StorageScanAnswer` per service that answered.
 *
 * The order is fixed and short (at most twelve calls, sequential on purpose
 * because this runs inside one host's worker): the two certificate reads, the
 * plain pages, the documented Synology API query, then the four protocol probes
 * and the anonymous SMB share list behind the SMB negotiate. No probe sends a
 * credential, reads a file or mounts anything; a certificate is evidence, never
 * trust. A refusal is a result and is never retried.
 *
 * The timeout is the app sweep's `discovery.timeout_ms`: a storage probe is the
 * same kind of bounded read, and a second knob would only let the two halves of
 * one sweep disagree about how long a silence is.
 */

import { CONFIG } from "../config/index.js";
import { STORAGE_HTTP_PORTS, STORAGE_TLS_PORTS } from "./catalogue.js";
import {
  evidenceFor,
  productOf,
  vendorFromCertificate,
  vendorFromSynologyApi,
  vendorFromTitle,
  type StorageEvidence,
  type StorageVendor,
} from "./fingerprints.js";
import type { TlsObservation } from "./observations.js";
import { listSmbSharesAnonymous } from "./smb.js";
import {
  probeMdnsServices,
  probeNbstat,
  probeNfs,
  probeSmbNegotiate,
  probeStorageHttp,
  probeTlsCertificate,
} from "./transports.js";

/** A share a device listed. P1 lists NFS exports; SMB and WebDAV need a session. */
export interface StorageShare {
  readonly protocol: "smb" | "nfs" | "webdav";
  /** The share's name as the device spells it — for NFS, the export path. */
  readonly name: string;
  /** Where the share lives on the device, when that differs from its name. */
  readonly path?: string;
  readonly comment?: string;
  /**
   * How the listing was obtained. `anonymous` is a query that answered with no
   * credential; `restricted` is a device that asked for one; `unknown` is a
   * share a person recorded, which this pass never produces.
   */
  readonly access: "anonymous" | "restricted" | "unknown";
  readonly readOnly?: boolean;
}

/** One storage device, with the evidence that named it and the shares it listed. */
export interface StorageCandidate {
  readonly host: string;
  /** The `.local` or NetBIOS name, when the host gave one. Never invented. */
  readonly name?: string;
  readonly vendor: StorageVendor;
  /** The catalogue's label for the vendor, or `File server` when nothing named it. */
  readonly label: string;
  readonly product?: string;
  /**
   * The SMB server's own GUID, when a negotiate answered with one. It is the
   * only stable identity a probe reads, so the store can match a device that
   * moved address to the row it already has instead of adding a second one.
   * No probe this pass speaks observes a model, so none is carried.
   */
  readonly serverGuid?: string;
  readonly confidence: "confirmed" | "possible";
  readonly protocols: readonly ("smb" | "nfs" | "webdav")[];
  readonly shares: readonly StorageShare[];
  readonly evidence: readonly {
    readonly seen: string;
    readonly strength: "confirm" | "hint";
  }[];
}

/** A service that answered while no probe could name the device it belongs to. */
export interface StorageScanAnswer {
  readonly host: string;
  readonly protocol: "http" | "tls" | "smb" | "nfs";
  /** Absent for ONC RPC, where portmapper assigns the port. */
  readonly port?: number;
  readonly detail: string;
}

/** What one host's storage probes produced. */
export interface StorageScanOutcome {
  readonly candidates: readonly StorageCandidate[];
  readonly answers: readonly StorageScanAnswer[];
  /** Every probe attempted, including a refusal: the same count the app sweep keeps. */
  readonly probes: number;
}

/**
 * The probes this pass speaks. Optional so a spec injects recorded answers and
 * no test touches the owner's LAN; production uses the transports.
 */
export interface StorageScanOperations {
  probeTls?: typeof probeTlsCertificate;
  probeHttp?: typeof probeStorageHttp;
  probeNbstat?: typeof probeNbstat;
  probeMdns?: typeof probeMdnsServices;
  probeNfs?: typeof probeNfs;
  probeSmb?: typeof probeSmbNegotiate;
  listSmbShares?: typeof listSmbSharesAnonymous;
}

export interface StorageScanOptions {
  readonly operations?: StorageScanOperations;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

/** SMB is the one protocol with a fixed port in this pass. */
const SMB_PORT = 445;

/**
 * The plain-HTTP page reads: `/` and `/ui/` on 80, `/` on 5000.
 *
 * TrueNAS redirects `/` to `/ui/` and its anonymous UI names nothing; the
 * Synology login title lives on the DSM page. The ports come from the catalogue
 * so the probe list and the fingerprint table cannot drift apart.
 */
const STORAGE_PAGES: readonly { readonly port: number; readonly path: string }[] = [
  { port: STORAGE_HTTP_PORTS[0], path: "/" },
  { port: STORAGE_HTTP_PORTS[0], path: "/ui/" },
  { port: STORAGE_HTTP_PORTS[1], path: "/" },
];

/** The documented no-authorization API discovery call, and its alternate entry. */
const SYNO_API_PORT = STORAGE_HTTP_PORTS[1];
const SYNO_API_QUERY = "api=SYNO.API.Info&version=1&method=query&query=all";
const SYNO_API_PATH = `/webapi/query.cgi?${SYNO_API_QUERY}`;
const SYNO_API_FALLBACK_PATH = `/webapi/entry.cgi?${SYNO_API_QUERY}`;

const MAX_CERTIFICATE_TEXT = 200;
const MAX_EXPORT_NAMES = 8;
const MAX_SHARE_NAMES = 8;

/** One certificate read, in a sentence a person can read. */
function describeCertificate(observation: TlsObservation): string {
  const subject = (observation.subject ?? "").trim().slice(0, MAX_CERTIFICATE_TEXT);
  if (subject.length > 0) return `TLS certificate subject "${subject}"`;
  const issuer = (observation.issuer ?? "").trim().slice(0, MAX_CERTIFICATE_TEXT);
  if (issuer.length > 0) return `TLS certificate issuer "${issuer}"`;
  return "TLS certificate with an empty subject";
}

/** An export list bounded for display: a stranger's mountd may list hundreds. */
function describeExports(paths: readonly string[]): string {
  const shown = paths.slice(0, MAX_EXPORT_NAMES).join(", ");
  const rest = paths.length - MAX_EXPORT_NAMES;
  return rest > 0 ? `NFS exports ${shown} (+${rest} more)` : `NFS exports ${shown}`;
}

/**
 * A share list is data, the way an export list is: the service answered a
 * protocol query with its own names. The evidence-source vocabulary has no SMB
 * share row, so the strength is stated here instead of widening that table.
 */
function shareEvidence(seen: string): StorageEvidence {
  return { vendor: "generic", product: productOf("generic"), seen, strength: "confirm" };
}

/** A share list is data, and the count it names is bounded for display. */
function describeShares(shares: readonly { readonly name: string }[]): string {
  const names = shares.map((share) => share.name);
  const shown = names.slice(0, MAX_SHARE_NAMES).join(", ");
  const rest = names.length - MAX_SHARE_NAMES;
  return rest > 0
    ? `SMB shares listed ${names.length}: ${shown} (+${rest} more)`
    : `SMB shares listed ${names.length}: ${shown}`;
}

/** One confirming signal, or two independent hints. A bare port settles nothing. */
function confidenceOf(evidence: readonly StorageEvidence[]): "confirmed" | "possible" {
  if (evidence.some((entry) => entry.strength === "confirm")) return "confirmed";
  return evidence.filter((entry) => entry.strength === "hint").length >= 2
    ? "confirmed"
    : "possible";
}

/**
 * Probe one host for storage and file services.
 *
 * The one rejection is the caller's own abort, matching the transports: a
 * timeout is "the host did not answer", a cancel is "nobody is waiting".
 */
export async function scanStorageHost(
  host: string,
  options: StorageScanOptions = {},
): Promise<StorageScanOutcome> {
  const { signal } = options;
  signal?.throwIfAborted();
  const timeoutMs = options.timeoutMs ?? CONFIG.discovery.timeoutMs.default;
  const operations = options.operations ?? {};
  const tlsProbe = operations.probeTls ?? probeTlsCertificate;
  const httpProbe = operations.probeHttp ?? probeStorageHttp;
  const nbstatProbe = operations.probeNbstat ?? probeNbstat;
  const mdnsProbe = operations.probeMdns ?? probeMdnsServices;
  const nfsProbe = operations.probeNfs ?? probeNfs;
  const smbProbe = operations.probeSmb ?? probeSmbNegotiate;
  const smbShareProbe = operations.listSmbShares ?? listSmbSharesAnonymous;

  let probes = 0;
  const evidence: StorageEvidence[] = [];
  const protocols = new Set<"smb" | "nfs" | "webdav">();
  const shares: StorageShare[] = [];
  /** Services that answered without naming anything, one line per port. */
  const unnamed: StorageScanAnswer[] = [];
  let mdnsName: string | undefined;
  let nbstatName: string | undefined;
  let serverGuid: string | undefined;

  const addEvidence = (entry: StorageEvidence): void => {
    if (evidence.some((seen) => seen.seen === entry.seen)) return;
    evidence.push(entry);
  };

  const addAnswer = (
    protocol: StorageScanAnswer["protocol"],
    port: number | undefined,
    detail: string,
  ): void => {
    const seen = unnamed.some((entry) => entry.protocol === protocol && entry.port === port);
    if (seen) return;
    unnamed.push({ host, protocol, ...(port === undefined ? {} : { port }), detail });
  };

  for (const port of STORAGE_TLS_PORTS) {
    probes += 1;
    const observation = await tlsProbe(host, port, timeoutMs, signal);
    if (!observation.open) continue;
    const vendor = vendorFromCertificate(observation);
    if (vendor !== null) {
      addEvidence(evidenceFor(vendor, "tls-cert", describeCertificate(observation)));
      continue;
    }
    addAnswer("tls", port, "the TLS certificate named no vendor");
  }

  for (const page of STORAGE_PAGES) {
    probes += 1;
    const observation = await httpProbe(host, page.port, page.path, timeoutMs, signal);
    if (!observation.open) continue;
    const named = vendorFromTitle(observation.body);
    if (named !== null) {
      addEvidence(evidenceFor(named.vendor, "page-title", `page title named ${named.product}`));
      continue;
    }
    addAnswer("http", page.port, `${page.path} answered; the page named no vendor`);
  }

  probes += 1;
  const syno = await httpProbe(host, SYNO_API_PORT, SYNO_API_PATH, timeoutMs, signal);
  if (syno.open) {
    const vendor = vendorFromSynologyApi(syno.body);
    if (vendor !== null) {
      addEvidence(evidenceFor(vendor, "synology-api", "the SYNO.API.Info query answered"));
    } else {
      // The documented call has a second entry point; it is asked only where the
      // first answer left the question open.
      probes += 1;
      const fallback = await httpProbe(
        host,
        SYNO_API_PORT,
        SYNO_API_FALLBACK_PATH,
        timeoutMs,
        signal,
      );
      const fallbackVendor = fallback.open ? vendorFromSynologyApi(fallback.body) : null;
      if (fallbackVendor !== null) {
        addEvidence(
          evidenceFor(fallbackVendor, "synology-api", "the SYNO.API.Info query answered"),
        );
      } else {
        addAnswer("http", SYNO_API_PORT, "the Synology API query named no vendor");
      }
    }
  }

  probes += 1;
  const nbstat = await nbstatProbe(host, timeoutMs, signal);
  if (nbstat.open) {
    // The workstation name is `<00>`; the group entry is the workgroup and is
    // never a host name.
    const workstation = nbstat.names.find((entry) => entry.suffix === 0x00 && !entry.group);
    const fromName = workstation?.name.trim();
    if (fromName !== undefined && fromName.length > 0) nbstatName = fromName;
    if (nbstat.names.some((entry) => entry.suffix === 0x20 && !entry.group)) {
      addEvidence(evidenceFor("generic", "nbstat", "NetBIOS <20> file-server role"));
    }
  }

  probes += 1;
  const mdns = await mdnsProbe(host, timeoutMs, signal);
  if (mdns.open) {
    const advertised = mdns.hostname?.trim();
    if (advertised !== undefined && advertised.length > 0) mdnsName = advertised;
    if (mdns.services.some((service) => service.toLowerCase().startsWith("_smb._tcp"))) {
      protocols.add("smb");
      addEvidence(evidenceFor("generic", "mdns", "mDNS advertises _smb._tcp"));
    }
  }

  probes += 1;
  const nfs = await nfsProbe(host, timeoutMs, signal);
  if (nfs.open) {
    if (nfs.exports.length > 0) {
      const paths = nfs.exports.map((entry) => entry.path);
      protocols.add("nfs");
      addEvidence(evidenceFor("generic", "nfs-export", describeExports(paths)));
      for (const entry of nfs.exports) {
        // MOUNTPROC_EXPORT says nothing about read-only, so nothing is claimed.
        shares.push({
          protocol: "nfs",
          name: entry.path,
          path: entry.path,
          access: "anonymous",
        });
      }
    } else if (nfs.detail === "portmapper and mountd answered") {
      // An empty export list is an open NFS service that listed nothing: one
      // hint, no share, and never a confirmation on its own.
      protocols.add("nfs");
      addEvidence({
        vendor: "generic",
        seen: "NFS mountd answered; no exports listed",
        strength: "hint",
      });
    } else {
      addAnswer("nfs", undefined, nfs.detail ?? "an RPC service answered");
    }
  }

  probes += 1;
  const smb = await smbProbe(host, timeoutMs, signal);
  if (smb.open) {
    if (smb.dialect !== undefined) {
      protocols.add("smb");
      // The GUID rides on the same answer; a server that answered without one
      // leaves the identity absent rather than guessing at it.
      if (smb.serverGuid !== undefined) serverGuid = smb.serverGuid;
      addEvidence(
        evidenceFor("generic", "smb-negotiate", `SMB negotiate answered (dialect ${smb.dialect})`),
      );
      // A negotiate is one hint; the share list is the data that turns it into
      // a device. It is asked once, anonymously, and a refusal adds nothing.
      probes += 1;
      const listing = await smbShareProbe(host, timeoutMs, signal);
      if (listing.open && listing.shares.length > 0) {
        protocols.add("smb");
        for (const share of listing.shares) {
          shares.push({
            protocol: "smb",
            name: share.name,
            ...(share.comment === undefined ? {} : { comment: share.comment }),
            access: "anonymous",
            ...(share.readOnly === undefined ? {} : { readOnly: share.readOnly }),
          });
        }
        addEvidence(shareEvidence(describeShares(listing.shares)));
      }
    } else {
      addAnswer("smb", SMB_PORT, smb.detail ?? "TCP answered; no SMB2 NEGOTIATE reply");
    }
  }

  signal?.throwIfAborted();
  const name = mdnsName ?? nbstatName;

  if (evidence.length === 0) {
    // Nothing named the device: every open service is one "answered" line. A
    // bare port is an observation, never a row.
    return { candidates: [], answers: unnamed, probes };
  }

  const naming =
    evidence.find((entry) => entry.vendor !== "generic" && entry.strength === "confirm") ??
    evidence.find((entry) => entry.vendor !== "generic");
  const vendor: StorageVendor = naming?.vendor ?? "generic";
  const product = productOf(vendor);
  const candidate: StorageCandidate = {
    host,
    ...(name === undefined ? {} : { name }),
    vendor,
    label: product ?? "File server",
    ...(product === undefined ? {} : { product }),
    ...(serverGuid === undefined ? {} : { serverGuid }),
    confidence: confidenceOf(evidence),
    protocols: [...protocols],
    shares,
    evidence: evidence.map((entry) => ({ seen: entry.seen, strength: entry.strength })),
  };
  // A host that produced a device is that row; the services it happens to leave
  // unlabelled are not a second, contradictory list.
  return { candidates: [candidate], answers: [], probes };
}
