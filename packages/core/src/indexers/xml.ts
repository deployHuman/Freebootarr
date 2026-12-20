/**
 * A deliberately minimal XML reader.
 *
 * Feeds are untrusted input, so this parser is a small state machine rather
 * than a general XML implementation: no DTD, no external entities, no custom
 * entity declarations, a fixed nesting cap and a hard byte cap. The byte cap is
 * `http.maxXmlBytes` from `config/` — the same number the fetcher applies — so
 * the parser and the transport cannot disagree about what "too large" means.
 * Anything it does not understand is a rejection, never a silent truncation — a
 * feed that loses its tail off a size cap must not look like a feed that ended.
 *
 * Namespace prefixes are preserved on element names; callers that only care
 * about the local name use `localName`.
 */

import { Buffer } from "node:buffer";

import { CONFIG } from "../config/index.js";
import { IndexerError } from "./types.js";

/**
 * A parser limit, not an operator bound: it caps recursion while reading, and
 * it is the same for every document because it describes this state machine's
 * stack, not a site's feed. The byte cap is the operator-facing one and lives
 * in `config/` (`http.maxXmlBytes`).
 */
export const XML_MAX_DEPTH = 64;

export interface XmlElement {
  readonly name: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly children: readonly XmlElement[];
  /** Concatenated character and CDATA content, in document order. */
  readonly text: string;
}

export interface XmlOptions {
  readonly maxBytes?: number;
  readonly maxDepth?: number;
}

interface MutableElement {
  name: string;
  attributes: Record<string, string>;
  children: MutableElement[];
  text: string;
}

const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9._:-]*$/;

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
};

function invalid(message: string): IndexerError {
  return new IndexerError("invalid-response", `xml: ${message}`);
}

function isSpace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

/**
 * The innermost open element. Every caller has already established that the stack
 * is not empty; reaching here would be a defect in this reader, not in the feed.
 */
function topOfStack(stack: readonly MutableElement[]): MutableElement {
  const element = stack[stack.length - 1];
  if (element === undefined) throw new TypeError("xml: the element stack is empty");
  return element;
}

function decodeEntities(raw: string): string {
  if (!raw.includes("&")) return raw;

  let out = "";
  let index = 0;
  while (index < raw.length) {
    const amp = raw.indexOf("&", index);
    if (amp < 0) {
      out += raw.slice(index);
      break;
    }
    out += raw.slice(index, amp);
    const semicolon = raw.indexOf(";", amp + 1);
    if (semicolon < 0) throw invalid("unterminated entity reference");
    const body = raw.slice(amp + 1, semicolon);
    if (body.length === 0) throw invalid("empty entity reference");

    if (body.startsWith("#")) {
      const hex = body.startsWith("#x") || body.startsWith("#X");
      const digits = body.slice(hex ? 2 : 1);
      if (!(hex ? /^[0-9A-Fa-f]+$/ : /^[0-9]+$/).test(digits)) {
        throw invalid(`invalid character reference &${body};`);
      }
      const code = Number.parseInt(digits, hex ? 16 : 10);
      if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
        throw invalid(`character reference &${body}; is not a valid code point`);
      }
      out += String.fromCodePoint(code);
    } else {
      const replacement = NAMED_ENTITIES[body];
      if (replacement === undefined) {
        throw invalid(`unknown entity &${body};`);
      }
      out += replacement;
    }
    index = semicolon + 1;
  }
  return out;
}

function toText(source: string | Uint8Array, maxBytes: number): string {
  if (typeof source === "string") {
    if (Buffer.byteLength(source, "utf8") > maxBytes) {
      throw invalid(`document exceeds ${maxBytes} bytes`);
    }
    return source;
  }
  if (!(source instanceof Uint8Array)) {
    throw new TypeError("an xml document must be a string or a Uint8Array");
  }
  if (source.byteLength > maxBytes) {
    throw invalid(`document exceeds ${maxBytes} bytes`);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(source);
  } catch (cause) {
    throw new IndexerError("invalid-response", "xml: document is not valid utf-8", {
      cause,
    });
  }
}

export function parseXml(source: string | Uint8Array, options: XmlOptions = {}): XmlElement {
  const maxBytes = options.maxBytes ?? CONFIG.http.maxXmlBytes.default;
  const maxDepth = options.maxDepth ?? XML_MAX_DEPTH;
  if (!Number.isInteger(maxBytes) || maxBytes < 1) {
    throw new TypeError("maxBytes must be a positive integer");
  }
  if (!Number.isInteger(maxDepth) || maxDepth < 1) {
    throw new TypeError("maxDepth must be a positive integer");
  }

  const text = toText(source, maxBytes);
  const length = text.length;

  let index = length > 0 && text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let root: MutableElement | null = null;
  const stack: MutableElement[] = [];

  while (index < length) {
    const open = text.indexOf("<", index);
    const textEnd = open < 0 ? length : open;

    if (textEnd > index) {
      const raw = text.slice(index, textEnd);
      if (stack.length === 0) {
        if (raw.trim().length > 0) throw invalid("text outside the root element");
      } else {
        topOfStack(stack).text += decodeEntities(raw);
      }
    }
    if (open < 0) break;

    if (text.startsWith("<!--", open)) {
      const end = text.indexOf("-->", open + 4);
      if (end < 0) throw invalid("unclosed comment");
      index = end + 3;
      continue;
    }

    if (text.startsWith("<![CDATA[", open)) {
      if (stack.length === 0) throw invalid("CDATA outside the root element");
      const end = text.indexOf("]]>", open + 9);
      if (end < 0) throw invalid("unclosed CDATA section");
      topOfStack(stack).text += text.slice(open + 9, end);
      index = end + 3;
      continue;
    }

    if (text.startsWith("<?", open)) {
      const end = text.indexOf("?>", open + 2);
      if (end < 0) throw invalid("unclosed processing instruction");
      index = end + 2;
      continue;
    }

    // Any other "<!" is a declaration: DOCTYPE, ENTITY and friends are exactly
    // the mechanisms this reader refuses rather than interprets.
    if (text.startsWith("<!", open)) {
      throw invalid("declarations and DTDs are not accepted");
    }

    if (text.startsWith("</", open)) {
      const end = text.indexOf(">", open + 2);
      if (end < 0) throw invalid("unclosed end tag");
      const rawName = text.slice(open + 2, end);
      if (rawName !== rawName.trimEnd()) throw invalid("whitespace inside an end tag");
      if (!NAME_PATTERN.test(rawName)) throw invalid(`invalid end tag </${rawName}>`);

      const top = stack.pop();
      if (top === undefined) throw invalid(`unexpected end tag </${rawName}>`);
      if (top.name !== rawName) {
        throw invalid(`unbalanced tags: <${top.name}> closed by </${rawName}>`);
      }
      if (stack.length === 0) root = top;
      index = end + 1;
      continue;
    }

    if (stack.length === 0 && root !== null) {
      throw invalid("more than one root element");
    }

    let cursor = open + 1;
    const nameStart = cursor;
    while (
      cursor < length &&
      !isSpace(text.charCodeAt(cursor)) &&
      text[cursor] !== "/" &&
      text[cursor] !== ">"
    ) {
      cursor += 1;
    }
    const name = text.slice(nameStart, cursor);
    if (!NAME_PATTERN.test(name)) throw invalid(`invalid start tag <${name}>`);

    const element: MutableElement = { name, attributes: {}, children: [], text: "" };
    let selfClosing = false;
    let closed = false;

    while (cursor < length) {
      while (cursor < length && isSpace(text.charCodeAt(cursor))) cursor += 1;
      if (cursor >= length) throw invalid(`unclosed tag <${name}>`);

      const character = text.charAt(cursor);
      if (character === ">") {
        cursor += 1;
        closed = true;
        break;
      }
      if (character === "/") {
        if (text[cursor + 1] !== ">") throw invalid(`invalid empty-element tag <${name}>`);
        cursor += 2;
        selfClosing = true;
        closed = true;
        break;
      }

      const attributeStart = cursor;
      while (
        cursor < length &&
        !isSpace(text.charCodeAt(cursor)) &&
        text[cursor] !== "=" &&
        text[cursor] !== ">" &&
        text[cursor] !== "/"
      ) {
        cursor += 1;
      }
      const attributeName = text.slice(attributeStart, cursor);
      if (!NAME_PATTERN.test(attributeName)) {
        throw invalid(`invalid attribute name in <${name}>`);
      }
      if (Object.hasOwn(element.attributes, attributeName)) {
        throw invalid(`duplicate attribute ${attributeName} in <${name}>`);
      }

      while (cursor < length && isSpace(text.charCodeAt(cursor))) cursor += 1;
      if (text[cursor] !== "=") {
        throw invalid(`attribute ${attributeName} in <${name}> has no value`);
      }
      cursor += 1;
      while (cursor < length && isSpace(text.charCodeAt(cursor))) cursor += 1;

      const quote = text[cursor];
      if (quote !== '"' && quote !== "'") {
        throw invalid(`attribute ${attributeName} in <${name}> is not quoted`);
      }
      cursor += 1;
      const valueEnd = text.indexOf(quote, cursor);
      if (valueEnd < 0) throw invalid(`unclosed attribute ${attributeName} in <${name}>`);
      const rawValue = text.slice(cursor, valueEnd);
      if (rawValue.includes("<")) {
        throw invalid(`attribute ${attributeName} in <${name}> contains '<'`);
      }
      element.attributes[attributeName] = decodeEntities(rawValue);
      cursor = valueEnd + 1;
    }
    if (!closed) throw invalid(`unclosed tag <${name}>`);

    if (stack.length > 0) {
      topOfStack(stack).children.push(element);
    }
    if (stack.length + 1 > maxDepth) {
      throw invalid(`nesting exceeds ${maxDepth} levels`);
    }

    if (selfClosing) {
      if (stack.length === 0) root = element;
    } else {
      stack.push(element);
    }
    index = cursor;
  }

  const unclosed = stack[stack.length - 1];
  if (unclosed !== undefined) throw invalid(`unclosed tag <${unclosed.name}>`);
  if (root === null) throw invalid("no root element");
  return root;
}

export function localName(name: string): string {
  const colon = name.indexOf(":");
  return colon < 0 ? name : name.slice(colon + 1);
}

export function childElements(element: XmlElement, name: string): XmlElement[] {
  const wanted = localName(name);
  return element.children.filter((child) => localName(child.name) === wanted);
}

export function firstChild(element: XmlElement, name: string): XmlElement | null {
  const wanted = localName(name);
  return element.children.find((child) => localName(child.name) === wanted) ?? null;
}

/** Trimmed text of the first matching child; null when absent or blank. */
export function childText(element: XmlElement, name: string): string | null {
  const text = firstChild(element, name)?.text.trim() ?? "";
  return text.length > 0 ? text : null;
}

export function attributeValue(element: XmlElement, name: string): string | null {
  return element.attributes[name] ?? null;
}
