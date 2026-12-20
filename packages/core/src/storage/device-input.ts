/**
 * A scanned candidate as a device a caller can save.
 *
 * The mapping lives in core so every caller agrees what "this device" means.
 * `name` falls back to the label because a row without a name is a row a person
 * cannot pick from a list, and the GUID rides along because it is the identity
 * the store matches on: the same device seen at a new address is the same row.
 */

import type { StorageCandidate } from "./scan.js";
import type { StorageDeviceInput } from "./types.js";

export function storageInputOfCandidate(candidate: StorageCandidate): StorageDeviceInput {
  return {
    host: candidate.host,
    name: candidate.name ?? candidate.label,
    vendor: candidate.vendor,
    ...(candidate.product === undefined ? {} : { product: candidate.product }),
    ...(candidate.serverGuid === undefined ? {} : { serverGuid: candidate.serverGuid }),
    confidence: candidate.confidence,
    addresses: [candidate.host],
    protocols: [...candidate.protocols],
    shares: [...candidate.shares],
    evidence: [...candidate.evidence],
  };
}
