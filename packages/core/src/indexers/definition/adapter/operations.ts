/**
 * The indexer's client-facing operations beyond search: resolving a release's
 * download link through the session, and the minimal endpoint probe.
 */

import { CONFIG } from "../../../config/index.js";
import { HttpError } from "../../../http/index.js";
import { looksLikeNzb, looksLikeTorrent } from "../../payload.js";
import { IndexerError, type DownloadPayload } from "../../types.js";
import { parseHtml } from "../html.js";
import { parseDefinitionPath, readDefinitionPath } from "../path.js";
import type { IndexerDefinition } from "../types.js";
import type { DefinitionClient } from "./client.js";
import { indexerErrorFromHttp } from "./errors.js";
import { requestPath } from "./request.js";

/**
 * Fetch the payload with the session the login established.
 *
 * A definition still declares one search request; this is not a second,
 * definition-controlled request. It is the same `downloadUrl` the row already
 * carried, fetched through the shared client so the origin lock, redirects,
 * byte cap and retries stay the client's. The whole point is the cookie: a
 * private tracker's download link is only valid for the signed-in session,
 * and a download client cannot hold that cookie.
 *
 * `unsupported` is for a definition that declares no `downloadUrl` at all: its
 * release link is handed to the client unchanged. Every other failure is
 * classified, so a deleted release is `gone`, a lost session is `auth` and an
 * HTML error page is not mistaken for a torrent.
 */
export async function resolveDownload(
  client: DefinitionClient,
  definition: IndexerDefinition,
  owner: string,
  downloadUrl: string,
): Promise<DownloadPayload> {
  if (definition.rows.fields.downloadUrl === undefined) {
    throw new IndexerError(
      "unsupported",
      `${owner} declares no downloadUrl; the client fetches the release's info link`,
    );
  }
  const target = downloadUrl.trim();
  if (target.startsWith("magnet:")) return { kind: "magnet", uri: target };

  let absolute: string;
  try {
    absolute = new URL(target, `${definition.baseUrl}/`).toString();
  } catch {
    throw new IndexerError("invalid-response", `${owner}: download url is not absolute`);
  }

  const response = await client.request(
    absolute,
    "application/x-bittorrent, application/x-nzb, */*",
    CONFIG.http.maxPayloadBytes.default,
    undefined,
    (error) => {
      if (error.status === 404 || error.status === 410) {
        return new IndexerError(
          "gone",
          `${owner}: the release is gone (HTTP ${error.status})`,
          { cause: error },
        );
      }
      return indexerErrorFromHttp(error, `${owner} could not fetch the release`);
    },
  );

  if (looksLikeTorrent(response.bytes)) {
    return { kind: "torrent", bytes: response.bytes };
  }
  if (looksLikeNzb(response.bytes)) {
    return { kind: "nzb", bytes: response.bytes };
  }
  throw new IndexerError(
    "invalid-response",
    `${owner}: payload is neither a torrent nor an nzb (received ${response.bytes.byteLength} bytes)`,
  );
}

/** Proves the endpoint answers now: one minimal search, never a cached answer. */
export async function testDefinition(
  client: DefinitionClient,
  definition: IndexerDefinition,
  owner: string,
): Promise<void> {
  const path = requestPath(
    definition,
    { kind: "text", query: "test", limit: 1 },
    1,
    0,
    () => client.credentialFor("apiKey"),
  );
  if (definition.response === "html") {
    // A page that parses is the proof that the site answered. Whether it holds
    // rows is the search's business; an empty result is a legitimate answer.
    parseHtml(await client.fetchText(path, undefined));
    return;
  }

  let payload: unknown;
  try {
    payload = await client.fetchJson(path, undefined);
  } catch (error) {
    if (HttpError.is(error)) throw indexerErrorFromHttp(error, `${owner} did not answer`);
    throw error;
  }
  const declared = definition.rows;
  const at = "at" in declared ? parseDefinitionPath(declared.at) : null;
  if (at === null || !Array.isArray(readDefinitionPath(payload, at))) {
    const rowsAt = "at" in declared ? declared.at : "";
    throw new IndexerError(
      "invalid-response",
      `${owner} answered, but rows.at (${rowsAt}) is not an array`,
    );
  }
}
