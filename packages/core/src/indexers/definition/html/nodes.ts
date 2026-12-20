/**
 * The HTML tree shape and its builder helpers: the public node contract, the
 * mutable parser node, the ordered-part bookkeeping and the tag vocabularies
 * the tokenizer and `textContent` share.
 */

import { decodeEntities } from "./entities.js";

/**
 * A parser limit, not an operator bound: a results page with more elements than
 * this is not a page a selector can usefully answer, and every element is memory
 * a hostile document chooses for us. The byte cap that usually arrives first is
 * `http.maxXmlBytes`; this is the backstop for a compact document that expands
 * into millions of tiny nodes.
 */
export const HTML_MAX_NODES = 65_536;

export interface HtmlNode {
  /** Lower-cased tag name; the synthetic document root is "#root". */
  readonly tag: string;
  /** Lower-cased attribute names; values decoded, quotes removed. */
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: readonly HtmlNode[];
  /** Text directly inside this node (not its children), entities decoded, not collapsed. */
  readonly text: string;
}

export interface MutableNode {
  tag: string;
  attrs: Record<string, string>;
  children: MutableNode[];
  text: string;
}

/** A text run or a child element, in source order. */
export type OrderedPart = string | HtmlNode;

/**
 * Parser-produced nodes carry their interleaving here. A hand-built `HtmlNode`
 * has no entry, and `textContent` falls back to its direct text followed by its
 * children — the most a single aggregate string can say.
 */
const orderedParts = new WeakMap<object, OrderedPart[]>();

export const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

export const RAW_TEXT_TAGS = new Set(["script", "style"]);

/**
 * Tags around which `textContent` inserts one space. HTML has no layout in this
 * reader, so "a block boundary" is a fixed list of elements whose text would
 * otherwise run into a neighbour's (cells, list items, paragraphs), plus `br`
 * and `hr`, which are explicit breaks rather than block boxes. Inline elements
 * are deliberately absent: `<span>a</span><span>b</span>` is the word `ab`.
 */
export const TEXT_BOUNDARY_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "br",
  "dd",
  "details",
  "dialog",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hgroup",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "ul",
]);

export function createNode(tag: string, attrs: Record<string, string>): MutableNode {
  const node: MutableNode = { tag, attrs, children: [], text: "" };
  orderedParts.set(node, []);
  return node;
}

export function appendText(node: MutableNode, raw: string, decode: boolean): void {
  if (raw.length === 0) return;
  const text = decode ? decodeEntities(raw) : raw;
  node.text += text;
  const parts = orderedParts.get(node);
  if (parts === undefined) return;
  const last = parts[parts.length - 1];
  if (typeof last === "string") {
    parts[parts.length - 1] = last + text;
  } else {
    parts.push(text);
  }
}

export function appendChild(parent: MutableNode, child: MutableNode): void {
  parent.children.push(child);
  orderedParts.get(parent)?.push(child);
}

export function partsOf(node: HtmlNode): readonly OrderedPart[] {
  const stored = orderedParts.get(node);
  if (stored !== undefined) return stored;
  // Hand-built node: the aggregate text is all the shape preserves, so emit it
  // before the children. Parser nodes never take this branch.
  return [node.text, ...node.children];
}
