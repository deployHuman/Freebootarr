/**
 * Parser routes.
 *
 * The parser is pure: a name in, evidence out. Exposing it matters because
 * "why did it think this was season 2" is the question every import bug starts
 * with, and until now the only way to ask it was to run the test suite.
 *
 * Two ways in, one behaviour. `GET` takes the name from the query so a shell
 * one-liner works, `POST` takes a body so the dashboard can send a name with
 * characters that survive a URL badly. A refusal is a 200 with `ok: false` and
 * a reason, not a 4xx: the caller asked a valid question and the parser's answer
 * is "this name says nothing". An HTTP error would conflate a bad request with
 * an unparseable release.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { parseReleaseName, type ParseContext, type ParseResult } from "@freebootarr/core";
import { HttpError, queryValue, requireText, send } from "./http.js";

export interface ParseDeps {
  readonly parse?: (name: string, context: ParseContext) => ParseResult;
}

interface ParseBody {
  readonly name?: unknown;
  readonly directory?: unknown;
  readonly seasonFolder?: unknown;
}

function contextFrom(body: ParseBody | null, url: URL): ParseContext {
  const context: { directory?: string; seasonFolder?: number } = {};
  const directory = body?.directory ?? queryValue(url, "directory");
  if (typeof directory === "string" && directory.trim().length > 0) {
    context.directory = directory.trim();
  }
  // A season folder implies a season *number*; the folder name is the evidence
  // the parser uses when the release name states none.
  const seasonFolder = body?.seasonFolder ?? queryValue(url, "seasonFolder");
  if (typeof seasonFolder === "number" && Number.isInteger(seasonFolder) && seasonFolder > 0) {
    context.seasonFolder = seasonFolder;
  } else if (typeof seasonFolder === "string" && /^\d+$/.test(seasonFolder)) {
    context.seasonFolder = Number(seasonFolder);
  }
  return context;
}

async function readJsonBody(request: IncomingMessage): Promise<ParseBody | null> {
  // A parse request is a name, not a payload; cap it so a stray upload cannot
  // be buffered into memory.
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buffer.byteLength;
    if (size > 64 * 1024) throw new HttpError(413, "request body is too large");
    chunks.push(buffer);
  }
  if (size === 0) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (parsed === null || typeof parsed !== "object") {
      throw new HttpError(400, "body must be a JSON object");
    }
    return parsed;
  } catch (cause) {
    if (cause instanceof HttpError) throw cause;
    throw new HttpError(400, "body must be valid JSON");
  }
}

export async function handleParse(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  deps: ParseDeps = {},
): Promise<boolean> {
  if (path !== "/api/parse") return false;

  const parse = deps.parse ?? parseReleaseName;

  if (method === "GET") {
    const name = requireText(queryValue(url, "name"), "name");
    const result = parse(name, contextFrom(null, url));
    send(response, 200, { input: { name, ...contextFrom(null, url) }, ...result });
    return true;
  }

  if (method === "POST") {
    const body = await readJsonBody(request);
    const name = requireText(body?.name, "name");
    const result = parse(name, contextFrom(body, url));
    send(response, 200, { input: { name, ...contextFrom(body, url) }, ...result });
    return true;
  }

  throw new HttpError(405, "method not allowed", { allow: "GET, POST" });
}
