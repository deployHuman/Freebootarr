/**
 * Download link resolution for Torznab/Newznab.
 *
 * A result link is a pointer; resolving it is the only call that fetches it.
 * A magnet is answered from the link itself, a torrent or NZB is identified by
 * its leading bytes, and a 404 on the link is `gone` (the release was deleted)
 * rather than the `unavailable` a 404 on a feed means.
 */

import { Buffer } from "node:buffer";

import { CONFIG } from "../../config/index.js";
import type { HttpResponse } from "../../http/index.js";
import { requireText } from "../../validators.js";
import { startsWithBytes } from "../payload.js";
import { IndexerError, type DownloadPayload } from "../types.js";
import { invalidResponse } from "./errors.js";
import { absoluteOrNull } from "./url.js";

const NZB_SNIFF_BYTES = 64 * 1024;

const TORRENT_PREFIX = new TextEncoder().encode("d8:announce");

function looksLikeNzb(bytes: Uint8Array): boolean {
  const head = Buffer.from(bytes.subarray(0, NZB_SNIFF_BYTES)).toString("latin1");
  const start = head.replace(/^\uFEFF/, "").trimStart();
  if (!start.startsWith("<?xml") && !start.startsWith("<nzb")) return false;
  return /<nzb(\s|>)/.test(head);
}

export interface ResolveDownloadOptions {
  readonly name: string;
  readonly downloadUrl: string;
  readonly base: URL;
  readonly get: (
    url: string,
    maxBytes: number,
    missing: "gone" | "unavailable",
  ) => Promise<HttpResponse>;
}

export async function resolveDownloadPayload(
  options: ResolveDownloadOptions,
): Promise<DownloadPayload> {
  const target = requireText(options.downloadUrl, "downloadUrl").trim();
  if (target.startsWith("magnet:")) return { kind: "magnet", uri: target };

  const current = absoluteOrNull(target, options.base);
  if (current === null) {
    throw new IndexerError(
      "invalid-response",
      `${options.name}: download url is not absolute`,
    );
  }

  const response = await options.get(
    current,
    CONFIG.http.maxPayloadBytes.default,
    "gone",
  );
  const bytes = response.bytes;

  if (startsWithBytes(bytes, TORRENT_PREFIX)) return { kind: "torrent", bytes };
  if (looksLikeNzb(bytes)) return { kind: "nzb", bytes };

  throw invalidResponse(
    `${options.name}: payload is neither a torrent nor an nzb (received ${bytes.byteLength} bytes)`,
  );
}
