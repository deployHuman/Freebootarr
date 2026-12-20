/**
 * The XML-RPC reader and writer for the rTorrent adapter.
 *
 * Only the elements rTorrent sends are understood, and no entity or DTD is ever
 * resolved, so a hostile torrent name cannot become a second request.
 */

import { decodeEntities } from "../text/index.js";

export interface RpcResponse {
  readonly fault: { readonly code: number; readonly message: string } | null;
  readonly value: unknown;
}

/** Thrown only inside this file; the public failures are `ClientError`s. */
export class MalformedXml extends Error {}

class XmlCursor {
  private index: number;
  private readonly xml: string;
  constructor(xml: string) {
    this.xml = xml;
    this.index = 0;
  }

  skipSpace(): void {
    while (this.index < this.xml.length && /\s/.test(this.xml[this.index] ?? "")) {
      this.index += 1;
    }
  }

  startsWith(token: string): boolean {
    return this.xml.startsWith(token, this.index);
  }

  take(token: string): boolean {
    if (!this.startsWith(token)) return false;
    this.index += token.length;
    return true;
  }

  expect(token: string): void {
    if (!this.take(token)) {
      throw new MalformedXml(`expected ${token} at offset ${this.index}`);
    }
  }

  until(token: string): string {
    const end = this.xml.indexOf(token, this.index);
    if (end < 0) throw new MalformedXml(`expected ${token} after offset ${this.index}`);
    const text = this.xml.slice(this.index, end);
    this.index = end + token.length;
    return text;
  }
}

/**
 * Reads one `<value>`. Only the elements rTorrent sends are understood, and no
 * entity or DTD is ever resolved, so a hostile torrent name cannot become a
 * second request.
 */
function parseValue(cursor: XmlCursor): unknown {
  cursor.expect("<value>");
  cursor.skipSpace();

  let value: unknown;
  if (cursor.take("<nil/>")) {
    value = null;
  } else if (cursor.take("<string>")) {
    value = decodeEntities(cursor.until("</string>"), { caseInsensitive: true });
  } else if (cursor.take("<i8>")) {
    value = Number(cursor.until("</i8>"));
  } else if (cursor.take("<i4>")) {
    value = Number(cursor.until("</i4>"));
  } else if (cursor.take("<int>")) {
    value = Number(cursor.until("</int>"));
  } else if (cursor.take("<double>")) {
    value = Number(cursor.until("</double>"));
  } else if (cursor.take("<boolean>")) {
    value = cursor.until("</boolean>").trim() === "1";
  } else if (cursor.take("<base64>")) {
    value = cursor.until("</base64>");
  } else if (cursor.take("<dateTime.iso8601>")) {
    value = cursor.until("</dateTime.iso8601>");
  } else if (cursor.take("<array>")) {
    value = parseArray(cursor);
  } else if (cursor.take("<struct>")) {
    value = parseStruct(cursor);
  } else {
    cursor.skipSpace();
    // An untagged value is the empty string: `<value></value>` is legal.
    value = "";
  }

  cursor.skipSpace();
  cursor.expect("</value>");
  return value;
}

function parseArray(cursor: XmlCursor): unknown[] {
  cursor.skipSpace();
  cursor.expect("<data>");
  cursor.skipSpace();
  const values: unknown[] = [];
  while (!cursor.startsWith("</data>")) {
    values.push(parseValue(cursor));
    cursor.skipSpace();
  }
  cursor.expect("</data>");
  cursor.skipSpace();
  cursor.expect("</array>");
  return values;
}

function parseStruct(cursor: XmlCursor): Record<string, unknown> {
  const record: Record<string, unknown> = {};
  cursor.skipSpace();
  while (!cursor.startsWith("</struct>")) {
    cursor.expect("<member>");
    cursor.skipSpace();
    cursor.expect("<name>");
    const name = decodeEntities(cursor.until("</name>"), { caseInsensitive: true });
    cursor.skipSpace();
    record[name] = parseValue(cursor);
    cursor.skipSpace();
    cursor.expect("</member>");
    cursor.skipSpace();
  }
  cursor.expect("</struct>");
  return record;
}

export function parseResponse(text: string): RpcResponse {
  const start = text.indexOf("<methodResponse>");
  const cursor = new XmlCursor(start < 0 ? text : text.slice(start + "<methodResponse>".length));
  cursor.skipSpace();

  if (cursor.take("<fault>")) {
    cursor.skipSpace();
    const fault = parseValue(cursor);
    if (typeof fault !== "object" || fault === null) {
      throw new MalformedXml("a fault without a struct");
    }
    const record = fault as Record<string, unknown>;
    const code = typeof record["faultCode"] === "number" ? record["faultCode"] : 0;
    const message = typeof record["faultString"] === "string" ? record["faultString"] : "";
    return { fault: { code, message }, value: null };
  }

  cursor.expect("<params>");
  cursor.skipSpace();
  cursor.expect("<param>");
  cursor.skipSpace();
  const value = parseValue(cursor);
  return { fault: null, value };
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function encodeValue(value: unknown): string {
  if (value === null) return "<value><nil/></value>";
  if (value instanceof Uint8Array) {
    return `<value><base64>${Buffer.from(value).toString("base64")}</base64></value>`;
  }
  if (typeof value === "string") return `<value><string>${escapeXml(value)}</string></value>`;
  if (typeof value === "boolean") {
    return `<value><boolean>${value ? "1" : "0"}</boolean></value>`;
  }
  if (typeof value === "number") {
    return Number.isInteger(value)
      ? `<value><i8>${value}</i8></value>`
      : `<value><double>${value}</double></value>`;
  }
  if (Array.isArray(value)) {
    return `<value><array><data>${value.map((entry) => encodeValue(entry)).join("")}</data></array></value>`;
  }
  const members = Object.entries(value as Record<string, unknown>)
    .map(
      ([name, entry]) =>
        `<member><name>${escapeXml(name)}</name>${encodeValue(entry)}</member>`,
    )
    .join("");
  return `<value><struct>${members}</struct></value>`;
}

export function buildCall(method: string, params: readonly unknown[]): string {
  const parts = params.map((param) => `<param>${encodeValue(param)}</param>`).join("");
  return `<?xml version="1.0"?><methodCall><methodName>${escapeXml(method)}</methodName><params>${parts}</params></methodCall>`;
}
