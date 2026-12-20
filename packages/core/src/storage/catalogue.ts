/**
 * The vendor table the fingerprint rules are driven from.
 *
 * A new vendor is a row, not a new branch: the measured two are the first rows,
 * and a generic title/certificate table (QNAP, ASUSTOR, WD, …) grows here one
 * measured fixture at a time. A row may only claim a signal that was actually
 * seen on a device — an invented marker is how a router becomes a NAS.
 */

import { type StorageVendor } from "./fingerprints.js";

export interface StorageFingerprint {
  readonly id: string;
  readonly label: string;
  readonly vendor: StorageVendor;
  /** Only where measured; matched against the raw HTML, entities normalised. */
  readonly titleMarkers?: readonly RegExp[];
  readonly certificateOrgs?: readonly string[];
}

export const STORAGE_FINGERPRINTS: readonly StorageFingerprint[] = [
  {
    id: "truenas",
    label: "TrueNAS",
    vendor: "truenas",
    certificateOrgs: ["iXsystems"],
    // No title marker on purpose. The measured TrueNAS UI serves an empty
    // <title id="main-page-title"></title> and contains no `truenas` string,
    // so a title rule invented here would name every empty-titled page.
  },
  {
    id: "synology",
    label: "Synology DSM",
    vendor: "synology",
    titleMarkers: [/synology\s+(?:disk|rack)station/i],
    // The measured certificate says `O=Synology Inc.`; the short form keeps a
    // replaced certificate with just `Synology` in the org usable.
    certificateOrgs: ["Synology"],
  },
];

/** Plain HTTP only; 443 and 5001 are certificate reads, not page reads. */
export const STORAGE_HTTP_PORTS = [80, 5000] as const;

export const STORAGE_TLS_PORTS = [443, 5001] as const;
