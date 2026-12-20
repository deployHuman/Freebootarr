/**
 * TrueNAS authenticated share browse: list SMB shares and NFS exports with the
 * operator's API key.
 */

import type { StorageShare } from "@freebootarr/core";
import { isRecord } from "../http.js";
import { httpsAnswer, parseJson } from "./https.js";
import type { StorageBrowseAnswer, StorageBrowseInput } from "./types.js";

const HTTPS_PORT = 443;

function truenasShares(value: unknown, protocol: "smb" | "nfs"): StorageShare[] {
  if (!Array.isArray(value)) return [];
  const shares: StorageShare[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const path = typeof entry.path === "string" ? entry.path : undefined;
    const name = protocol === "smb" && typeof entry.name === "string" ? entry.name : path;
    if (name === undefined || name.length === 0) continue;
    shares.push({
      protocol,
      name,
      ...(path === undefined ? {} : { path }),
      access: "restricted",
    });
  }
  return shares;
}

export async function browseTrueNas(input: StorageBrowseInput): Promise<StorageBrowseAnswer> {
  const { host } = input.device;
  const headers = { authorization: `Bearer ${input.apiKey ?? ""}` };
  try {
    const smb = await httpsAnswer(host, HTTPS_PORT, "/api/v2.0/sharing/smb", {
      method: "GET",
      headers,
    });
    if (smb.status === 401 || smb.status === 403) {
      return { shares: [], refusal: "the device refused the API key" };
    }
    if (smb.status < 200 || smb.status >= 300) {
      return {
        shares: [],
        refusal: `the device answered ${smb.status} for the SMB share list`,
      };
    }
    const nfs = await httpsAnswer(host, HTTPS_PORT, "/api/v2.0/sharing/nfs", {
      method: "GET",
      headers,
    });
    if (nfs.status === 401 || nfs.status === 403) {
      return { shares: [], refusal: "the device refused the API key" };
    }
    if (nfs.status < 200 || nfs.status >= 300) {
      return {
        shares: [],
        refusal: `the device answered ${nfs.status} for the NFS export list`,
      };
    }
    return {
      shares: [
        ...truenasShares(parseJson(smb.text), "smb"),
        ...truenasShares(parseJson(nfs.text), "nfs"),
      ],
    };
  } catch {
    return { shares: [], refusal: "the device did not answer the authenticated share list" };
  }
}
