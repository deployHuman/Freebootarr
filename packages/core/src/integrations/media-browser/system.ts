/**
 * System-level MediaBrowser reads: the connection test, the library refresh,
 * the MusicBrainz-tenant probe and the library and user listings.
 *
 * A failure still leaves the port's error taxonomy in charge: the credential
 * travels only in the header, so a message names the operation and never the
 * URL, a search term or the key.
 */

import { isRecord } from "../../json.js";
import { IntegrationError } from "../errors.js";
import { mediaLibrariesOf, type MediaLibrary } from "../library-folders.js";
import { musicBrainzTenantOf, type MusicBrainzTenant } from "../musicbrainz-tenant.js";
import type { MediaServerUser } from "../media-server.js";
import type { IntegrationHttp } from "../request.js";
import { normaliseUsers } from "./mapping.js";

export async function testServer(
  http: IntegrationHttp,
  family: "jellyfin" | "emby",
): Promise<void> {
  const response = await http.request("/System/Info", "the system information request");
  const payload = http.readJson(response, "the system information response");
  if (!isRecord(payload)) {
    throw new IntegrationError(
      "invalid",
      "the server answered but not with media-server system information",
    );
  }
  const product = typeof payload.ProductName === "string" ? payload.ProductName : "";
  if (family === "jellyfin" && /emby/i.test(product)) {
    throw new IntegrationError(
      "invalid",
      "this is an Emby server; add it as Emby, not Jellyfin",
    );
  }
  if (family === "emby" && /jellyfin/i.test(product)) {
    throw new IntegrationError(
      "invalid",
      "this is a Jellyfin server; add it as Jellyfin, not Emby",
    );
  }
}

export async function requestLibraryRefresh(http: IntegrationHttp): Promise<void> {
  await http.request("/Library/Refresh", "the library refresh request", { method: "POST" });
}

export async function readMusicBrainzTenant(http: IntegrationHttp): Promise<MusicBrainzTenant> {
  const readOptional = async (route: string): Promise<unknown> => {
    try {
      const response = await http.request(route, "the configuration probe", { allowNotFound: true });
      if (response === null) return null;
      // `readJson` throws `IntegrationError` on a body that is not JSON, which
      // the catch below turns into "unknown" — the same answer as a 404.
      return http.readJson(response, "the configuration probe");
    } catch {
      return null;
    }
  };

  const [plugins, libraries] = await Promise.all([
    readOptional("/Plugins"),
    readOptional("/Library/VirtualFolders"),
  ]);
  return musicBrainzTenantOf({ plugins, libraries });
}

export async function readLibraries(http: IntegrationHttp): Promise<readonly MediaLibrary[]> {
  const read = async (route: string): Promise<readonly MediaLibrary[] | null> => {
    const response = await http.request(route, "the library listing", { allowNotFound: true });
    if (response === null) return null;
    return mediaLibrariesOf(http.readJson(response, "the library listing"));
  };
  const folders = await read("/Library/VirtualFolders");
  if (folders !== null && folders.length > 0) return folders;
  const names = await read("/Library/MediaFolders");
  // An empty virtual-folder list on a server that also has none by name is the
  // honest "no libraries yet", so the fallback's absence is not an error either.
  return folders ?? names ?? [];
}

export async function readUsers(http: IntegrationHttp): Promise<readonly MediaServerUser[]> {
  const response = await http.request("/Users", "the user listing");
  const payload = http.readJson(response, "the user listing");
  return normaliseUsers(payload);
}
