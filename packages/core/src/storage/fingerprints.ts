/**
 * Fingerprint rules: pure functions over an observation, no I/O.
 *
 * Each rule is either a **confirm** — the signal itself names the vendor — or a
 * **hint**, which narrows a device without naming it. The plan's split is kept
 * literally: a replaced TrueNAS certificate plus `401: Unauthorized` behind
 * nginx is a hint, not a confirmation, and an SMB dialect or a NetBIOS name is
 * never a vendor. A title with no marker stays `null`; guessing from silence is
 * how a Windows PC becomes a NAS.
 */

import { STORAGE_FINGERPRINTS } from "./catalogue.js";
import {
  type HttpObservation,
  type NbstatObservation,
  type TlsObservation,
} from "./observations.js";

export type StorageVendor = "truenas" | "synology" | "generic";

/**
 * A product label as the catalogue spells it. Deliberately open: the table grows
 * one measured row at a time, and the label is the row's, not a second list's.
 */
export type StorageProduct = string;

export function productOf(vendor: StorageVendor): StorageProduct | undefined {
  return STORAGE_FINGERPRINTS.find((fingerprint) => fingerprint.vendor === vendor)?.label;
}

function headerValue(
  headers: Readonly<Record<string, string>> | undefined,
  name: string,
): string | null {
  if (headers === undefined) return null;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) return value;
  }
  return null;
}

/**
 * A certificate's organisation names a vendor.
 *
 * `decodeTlsNames` has already flattened the DN (`CN=…, O=…`), so this is a
 * substring rule over one line. It deliberately reads both subject and issuer:
 * an appliance answering with its own CA puts the same org in both.
 */
export function vendorFromCertificate(observation: TlsObservation): StorageVendor | null {
  const haystack = `${observation.subject ?? ""} ${observation.issuer ?? ""}`.toLowerCase();
  if (haystack.trim().length === 0) return null;
  for (const fingerprint of STORAGE_FINGERPRINTS) {
    for (const org of fingerprint.certificateOrgs ?? []) {
      if (haystack.includes(org.toLowerCase())) return fingerprint.vendor;
    }
  }
  return null;
}

/**
 * The login page's title names Synology; nothing else measured names itself.
 *
 * `&nbsp;` is decoded first because the measured page is
 * `<title>DiskStation -&nbsp;Synology&nbsp;DiskStation</title>` — the entity, not a
 * space, sits between the words in the raw HTML. TrueNAS deliberately has no
 * marker here: its measured UI title is empty and the document says nothing.
 */
export function vendorFromTitle(
  body: string | undefined,
): { vendor: StorageVendor; product: StorageProduct } | null {
  if (typeof body !== "string" || body.length === 0) return null;
  const text = body.replace(/&nbsp;|&#160;/gi, " ");
  for (const fingerprint of STORAGE_FINGERPRINTS) {
    if ((fingerprint.titleMarkers ?? []).some((marker) => marker.test(text))) {
      return { vendor: fingerprint.vendor, product: fingerprint.label };
    }
  }
  return null;
}

/**
 * The documented no-authorization API discovery call answers `success:true` and
 * a `data` object keyed by API name. One `SYNO.` key is enough; the names are
 * the vendor's own.
 */
export function vendorFromSynologyApi(body: string | undefined): StorageVendor | null {
  if (typeof body !== "string" || body.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== "object" || parsed === null) return null;
    const record = parsed as { success?: unknown; data?: unknown };
    if (record.success !== true) return null;
    if (typeof record.data !== "object" || record.data === null) return null;
    return Object.keys(record.data).some((key) => key.startsWith("SYNO.")) ? "synology" : null;
  } catch {
    return null;
  }
}

/** The measured WebDAV realm is `Basic realm="SYNO_WebDAV Storage"`. */
export function vendorFromWebdavRealm(
  headers: Readonly<Record<string, string>> | undefined,
): StorageVendor | null {
  const challenge = headerValue(headers, "www-authenticate");
  if (challenge === null) return null;
  return /realm\s*=\s*"?SYNO_WebDAV Storage"?/i.test(challenge) ? "synology" : null;
}

/**
 * The TrueNAS anonymous REST answer is a **hint**, never a confirmation: a
 * replaced certificate and an nginx in front could serve the same 401 shape.
 * Only the caller decides what to do with the vendor this returns; the plan's
 * evidence factory labels this source `hint`.
 */
export function vendorFromTrueNasApi(observation: HttpObservation): StorageVendor | null {
  if (observation.status !== 401) return null;
  if (!(observation.body ?? "").trimStart().startsWith("401: Unauthorized")) return null;
  const server = headerValue(observation.headers, "server");
  if (server === null || !/nginx/i.test(server)) return null;
  return "truenas";
}

/**
 * A NetBIOS name, for display only — never a vendor.
 *
 * The `<20>` suffix is the file-server role, which is the one entry worth
 * showing; a name with no `<20>` entry still identifies the host on the wire, so
 * the first unique name is kept. Nothing here says what the host is.
 */
export function vendorFromNbstat(observation: NbstatObservation): string | null {
  const fileServer = observation.names.find((entry) => entry.suffix === 0x20 && !entry.group);
  const chosen =
    fileServer ?? observation.names.find((entry) => !entry.group && entry.name.length > 0);
  const name = chosen?.name.trim();
  return name !== undefined && name.length > 0 ? name : null;
}

/** How a signal may be used: a confirm names the vendor, a hint only narrows. */
export type StorageEvidenceStrength = "confirm" | "hint";

/**
 * The signal a piece of evidence came from. The strength is a property of the
 * source, so a later caller cannot relabel a hint as a confirm.
 */
export type StorageEvidenceSource =
  | "tls-cert"
  | "page-title"
  | "synology-api"
  | "webdav-realm"
  | "truenas-api"
  | "smb-negotiate"
  | "nfs-export"
  | "nbstat"
  | "mdns";

export interface StorageEvidence {
  readonly vendor: StorageVendor;
  readonly product?: StorageProduct | undefined;
  readonly seen: string;
  readonly strength: StorageEvidenceStrength;
}

/**
 * Only these signals name a service outright; everything else narrows.
 *
 * `nfs-export` is here because an export list is the service's own data, the way
 * a page title is: the mountd answered a protocol query and named its exports.
 * It confirms the *service*, not a vendor — the vendor stays `generic` — and an
 * empty list is the caller's hint, not this source's confirmation.
 */
const CONFIRM_SOURCES: ReadonlySet<StorageEvidenceSource> = new Set<StorageEvidenceSource>([
  "tls-cert",
  "page-title",
  "synology-api",
  "webdav-realm",
  "nfs-export",
]);

export function evidenceFor(
  vendor: StorageVendor,
  source: StorageEvidenceSource,
  seen: string,
): StorageEvidence {
  const product = productOf(vendor);
  return {
    vendor,
    ...(product === undefined ? {} : { product }),
    seen,
    strength: CONFIRM_SOURCES.has(source) ? "confirm" : "hint",
  };
}
