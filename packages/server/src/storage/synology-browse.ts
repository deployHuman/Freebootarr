/**
 * Synology authenticated share browse: sign in, list shares, sign out.
 */

import type { StorageShare } from "@freebootarr/core";
import { isRecord } from "../http.js";
import { httpsAnswer, parseJson } from "./https.js";
import type { StorageBrowseAnswer, StorageBrowseInput } from "./types.js";

const SYNOLOGY_PORT = 5001;

function synologyErrorCode(value: unknown): number | null {
  if (!isRecord(value) || !isRecord(value.error)) return null;
  return typeof value.error.code === "number" ? value.error.code : null;
}

function synologySentence(prefix: string, code: number | null): string {
  return code === null ? prefix : `${prefix} (Synology error ${code})`;
}

function synologyShares(value: unknown): StorageShare[] {
  if (!isRecord(value) || !isRecord(value.data) || !Array.isArray(value.data.shares)) return [];
  const shares: StorageShare[] = [];
  for (const entry of value.data.shares) {
    if (!isRecord(entry) || typeof entry.name !== "string" || entry.name.length === 0) continue;
    shares.push({
      protocol: "smb",
      name: entry.name,
      ...(typeof entry.path === "string" && entry.path.length > 0 ? { path: entry.path } : {}),
      // Reaching this list took the account, so the listing is restricted by
      // definition even though this one call carried it.
      access: "restricted",
    });
  }
  return shares;
}

export async function browseSynology(input: StorageBrowseInput): Promise<StorageBrowseAnswer> {
  const { host } = input.device;
  let sid: string | null = null;
  try {
    // The login is a POST body, not a query string: the password never enters
    // a URL that a proxy or an access log could write down.
    const login = await httpsAnswer(host, SYNOLOGY_PORT, "/webapi/auth.cgi", {
      method: "POST",
      body: new URLSearchParams({
        api: "SYNO.API.Auth",
        version: "3",
        method: "login",
        account: input.username ?? "",
        passwd: input.password ?? "",
        session: "FileStation",
        format: "sid",
      }),
    });
    const parsed = parseJson(login.text);
    if (!isRecord(parsed) || parsed.success !== true || !isRecord(parsed.data)) {
      return {
        shares: [],
        refusal: synologySentence(
          "the device refused the sign-in",
          synologyErrorCode(parsed),
        ),
      };
    }
    if (typeof parsed.data.sid !== "string" || parsed.data.sid.length === 0) {
      return { shares: [], refusal: "the device signed in without returning a session" };
    }
    sid = parsed.data.sid;

    const listing = await httpsAnswer(host, SYNOLOGY_PORT, "/webapi/entry.cgi", {
      method: "POST",
      body: new URLSearchParams({
        api: "SYNO.FileStation.List",
        version: "2",
        method: "list_share",
        _sid: sid,
      }),
    });
    const listed = parseJson(listing.text);
    if (!isRecord(listed) || listed.success !== true) {
      return {
        shares: [],
        refusal: synologySentence(
          "the device refused the share list",
          synologyErrorCode(listed),
        ),
      };
    }
    return { shares: synologyShares(listed) };
  } catch {
    // A timeout, a refused socket or a body that is not JSON is the device's
    // silence, not a 500: the caller gets the sentence and the form stays open.
    return { shares: [], refusal: "the device did not answer the authenticated share list" };
  } finally {
    if (sid !== null) {
      try {
        await httpsAnswer(host, SYNOLOGY_PORT, "/webapi/auth.cgi", {
          method: "POST",
          body: new URLSearchParams({
            api: "SYNO.API.Auth",
            version: "3",
            method: "logout",
            session: "FileStation",
            _sid: sid,
          }),
        });
      } catch {
        // The session is already spent; a failed logout changes nothing here.
      }
    }
  }
}
