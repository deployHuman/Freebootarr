/**
 * Add and control operations.
 *
 * SABnzbd has no user labels, so a marker cannot be planted and the `nzo_id`
 * returned by an add is the only correlation. And it cannot accept a file path,
 * a magnet or a torrent: an NZB is either a URL the client fetches or bytes
 * this adapter uploads, and nothing is written to disk on either path.
 */

import { createHash, randomUUID } from "node:crypto";

import type { Logger } from "../../logs/logger.js";
import { asRecord } from "../../json.js";
import { assertPayloadBytes } from "../transport.js";
import {
  ClientError,
  type AddRequest,
  type AddResult,
  type ClientFile,
  type RemoveOptions,
} from "../types.js";
import { asString, clampUnit, coerceNumber } from "../values.js";
import { findItemByName, getItem } from "./mapping.js";
import { isJobId, megabytes } from "./protocol.js";
import {
  firstId,
  isDuplicateRefusal,
  UnexplainedRefusal,
} from "./responses.js";
import type { SabTransport } from "./transport.js";

/** The NZB itself, as the indexer layer returns it in `{ kind: "nzb", bytes }`. */
export interface SabNzbPayload {
  /** The document, sent as the multipart file part. Nothing touches the disk. */
  readonly bytes: Uint8Array;
  /** Filename SABnzbd records; the job name unless `name` says otherwise. */
  readonly name?: string;
}

export interface SabNzbAddOptions {
  /** Job name; SABnzbd's `nzbname`. */
  readonly name?: string;
  /** Overrides the adapter's configured category. */
  readonly category?: string;
  /** Add with SABnzbd's Paused priority instead of starting it. */
  readonly paused?: boolean;
}

/**
 * A bounded memory of the links and payloads this process has sent. The client
 * is the record; this only answers "is this the same add again?" without a
 * second request. A few kilobytes, not a durable index.
 */
const RECENT_ADDS = 256;

/** SABnzbd's Paused priority; -100 would mean "the category's default". */
const PAUSED_PRIORITY = "-2";

export interface SabClientContext {
  readonly clientId: string;
  readonly category: string | null;
  readonly logger: Logger;
  readonly transport: SabTransport;
  readonly recent: Map<string, string>;
}

/**
 * The multipart header is the only place the name is used, and the name comes
 * from a release title: quotes, slashes and newlines would break or extend the
 * header, so they never survive.
 */
function nzbFileName(name: string | undefined): string {
  const base = (name ?? "download")
    .replace(/\.nzb$/i, "")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^[._-]+/, "");
  return `${(base.length > 0 ? base : "download").slice(0, 120)}.nzb`;
}

function multipart(
  fields: Readonly<Record<string, string | undefined>>,
  file: { readonly name: string; readonly bytes: Uint8Array },
): { readonly body: Uint8Array; readonly contentType: string } {
  const boundary = `----freebootarr-${randomUUID()}`;
  const chunks: Uint8Array[] = [];
  const push = (text: string): void => {
    chunks.push(Buffer.from(text, "utf8"));
  };

  for (const [field, value] of Object.entries(fields)) {
    if (value === undefined || value.length === 0) continue;
    const single = value.replace(/[\r\n]+/g, " ").trim();
    if (single.length === 0) continue;
    push(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"\r\n\r\n${single}\r\n`);
  }
  push(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="name"; filename="${file.name}"\r\n` +
      "Content-Type: application/x-nzb\r\n\r\n",
  );
  chunks.push(file.bytes);
  push(`\r\n--${boundary}--\r\n`);

  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

export async function addJob(ctx: SabClientContext, request: AddRequest): Promise<AddResult> {
  if ((request.savePath ?? "").trim().length > 0) {
    // SABnzbd has one download directory per category, not per job. Silently
    // dropping a destination is how a download lands where nobody looks.
    throw new ClientError(
      "unsupported",
      "SABnzbd has no per-job download path; set it on the category",
    );
  }

  if (request.payload !== undefined) {
    const payload = request.payload;
    assertPayloadBytes(payload.bytes, "NZB");
    const filename = (payload.filename ?? "").trim().replace(/\.nzb$/i, "");
    const jobName = (request.name ?? filename).trim() || "download";
    const options: SabNzbAddOptions = {
      name: jobName,
      ...(request.category === undefined ? {} : { category: request.category }),
      ...(request.paused === true ? { paused: true } : {}),
    };
    return addNzbPayload(ctx, { bytes: payload.bytes, name: jobName }, options);
  }

  const link = request.link?.trim() ?? "";
  if (link.length === 0) throw new ClientError("rejected", "an NZB link is required");

  let target: URL;
  try {
    target = new URL(link);
  } catch {
    throw new ClientError("rejected", "the link is not a URL SABnzbd can fetch");
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    // A magnet, a `.torrent` path or a `file:` URL is not something SABnzbd
    // fetches. Saying so is a refusal the manager may fail over; sending it
    // would be a silent no-op on the client.
    throw new ClientError(
      "unsupported",
      `SABnzbd fetches an NZB over http; ${target.protocol} is not one`,
    );
  }

  // SABnzbd has no user labels, so `request.tags` cannot be planted. The
  // nzo_id the add returns is the correlation, and reporting a tag the
  // client does not hold would make the marker look observable when it is
  // not.
  return addLink(ctx, link, request.name, request.category, request.paused === true);
}

/**
 * The upload path for `{ kind: "nzb", bytes }`: the bytes become a multipart
 * part and nothing is written to a temporary file. A file path would make
 * the adapter depend on the indexer and the client sharing a filesystem, and
 * no boundary here promises that.
 */
export async function addNzbPayload(
  ctx: SabClientContext,
  payload: SabNzbPayload,
  options: SabNzbAddOptions = {},
): Promise<AddResult> {
  const bytes = payload.bytes;
  assertPayloadBytes(bytes, "NZB");

  const jobName = (options.name ?? payload.name ?? "download").trim() || "download";
  const key = `nzb:${createHash("sha256").update(bytes).digest("hex")}`;
  const file = { name: nzbFileName(options.name ?? payload.name), bytes };

  return addWith(ctx, key, jobName, async () => {
    const { body, contentType } = multipart(
      {
        nzbname: jobName,
        cat: options.category ?? ctx.category ?? undefined,
        priority: options.paused === true ? PAUSED_PRIORITY : undefined,
      },
      file,
    );
    return ctx.transport.call("addfile", {}, {
      method: "POST",
      body,
      contentType,
      what: "adding a download",
      mutating: true,
    });
  });
}

export async function removeJob(
  ctx: SabClientContext,
  id: string,
  options: RemoveOptions = {},
): Promise<void> {
  const target = id.trim();
  // Never `all`, `failed`, `completed` or a comma list: those would remove
  // jobs the caller never named. An id that cannot name one job removes
  // nothing, which is the idempotent answer the port asks for.
  if (!isJobId(target)) return;

  const delFiles = options.deleteFiles === true ? "1" : "0";
  // A job is in the queue while it downloads and in the history afterwards,
  // and it can move between the two mid-call. Both deletes are idempotent,
  // so asking both is cheaper than guessing and never removes a second job.
  await ctx.transport.call(
    "queue",
    { name: "delete", value: target, del_files: delFiles },
    { what: `removing ${target}`, mutating: true },
  );
  await ctx.transport.call(
    "history",
    // Without `archive=0` SABnzbd moves the item to its archive instead of
    // removing it; the port's remove means gone.
    { name: "delete", value: target, del_files: delFiles, archive: "0" },
    { what: `removing ${target}`, mutating: true },
  );
}

/**
 * SABnzbd's article-level file list, for a caller that asks for it. `get()`
 * and `list()` never pay for it: a completed job is reported as one folder
 * (`contentPath`), and `get_files` is documented for a queued job.
 */
export async function listJobFiles(
  ctx: SabClientContext,
  id: string,
): Promise<readonly ClientFile[]> {
  const target = id.trim();
  if (!isJobId(target)) return [];

  let body: Record<string, unknown>;
  try {
    body = await ctx.transport.call("get_files", { value: target }, {
      what: `listing the files of ${target}`,
    });
  } catch (error) {
    // A job that left the queue between the listing and this call has no
    // article list; that is an absence, not an outage.
    if (ClientError.is(error) && error.kind === "rejected") return [];
    throw error;
  }

  const files = body["files"];
  if (!Array.isArray(files)) return [];

  const result: ClientFile[] = [];
  for (const value of files) {
    const file = asRecord(value);
    if (file === null) continue;
    const name = asString(file["filename"])?.trim() ?? "";
    if (name.length === 0) continue;
    const sizeMb = coerceNumber(file["mb"]);
    const leftMb = coerceNumber(file["mbleft"]);
    const status = asString(file["status"])?.trim() ?? "";
    result.push({
      name,
      sizeBytes: megabytes(file["mb"]) ?? 0,
      progress:
        status === "finished"
          ? 1
          : status === "active" && sizeMb !== null && sizeMb > 0 && leftMb !== null
            ? clampUnit(1 - leftMb / sizeMb)
            : 0,
    });
  }
  return result;
}

async function addLink(
  ctx: SabClientContext,
  link: string,
  name: string | undefined,
  category: string | undefined,
  paused: boolean,
): Promise<AddResult> {
  return addWith(ctx, `url:${link}`, name, async () =>
    ctx.transport.call(
      "addurl",
      {
        name: link,
        nzbname: name,
        cat: category ?? ctx.category ?? undefined,
        priority: paused ? PAUSED_PRIORITY : undefined,
      },
      { what: "adding a download", mutating: true },
    ),
  );
}

async function addWith(
  ctx: SabClientContext,
  key: string,
  name: string | undefined,
  send: () => Promise<Record<string, unknown>>,
): Promise<AddResult> {
  const known = ctx.recent.get(key);
  if (known !== undefined) {
    const existing = await getItem(ctx.transport, known);
    if (existing !== null) return adopt(ctx, key, existing.id);
    // Removed or imported away since it was added; the memory is stale.
    ctx.recent.delete(key);
  }

  let body: Record<string, unknown>;
  try {
    body = await send();
  } catch (error) {
    // A duplicate refusal, or the result that conflates duplicate with "could
    // not process", means the job may already be there. Neither may fail
    // over: that would send the same release to a second client.
    if (!(error instanceof UnexplainedRefusal) && !isDuplicateRefusal(error)) throw error;
    const existing = name === undefined ? null : await findItemByName(ctx.transport, name);
    if (existing !== null) return adopt(ctx, key, existing.id);
    if (error instanceof UnexplainedRefusal) throw error;
    throw new ClientError(
      "unavailable",
      "adding a download: the client called it a duplicate but did not name it",
      { mayHaveLanded: true },
    );
  }

  const id = firstId(body);
  if (id !== null) {
    // SABnzbd can also answer `status: true` with the id of a duplicate it
    // moved to its history. The protocol does not distinguish that from a
    // fresh add, so `duplicate` stays false; the id is right either way.
    remember(ctx, key, id);
    ctx.logger.debug("job added", { clientId: ctx.clientId, id, duplicate: false });
    return { id, duplicate: false };
  }

  // SABnzbd accepts without naming a job when its own duplicate detection
  // suppresses the add. The job is then already there under the name we
  // asked for; adopting it is the only answer that is both true and free of
  // a second download.
  const existing = name === undefined ? null : await findItemByName(ctx.transport, name);
  if (existing !== null) return adopt(ctx, key, existing.id);

  // The request was sent and answered but the id is missing. That is an
  // unknown outcome: resending could create a second job, so the caller has
  // to reconcile by id or by name instead.
  throw new ClientError(
    "unavailable",
    "adding a download: the client accepted it but did not name it",
    { mayHaveLanded: true },
  );
}

function adopt(ctx: SabClientContext, key: string, id: string): AddResult {
  remember(ctx, key, id);
  ctx.logger.debug("job already held", { clientId: ctx.clientId, id, duplicate: true });
  return { id, duplicate: true };
}

function remember(ctx: SabClientContext, key: string, id: string): void {
  ctx.recent.delete(key);
  ctx.recent.set(key, id);
  while (ctx.recent.size > RECENT_ADDS) {
    const oldest = ctx.recent.keys().next().value;
    if (oldest === undefined) break;
    ctx.recent.delete(oldest);
  }
}
