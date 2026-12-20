/**
 * A tolerant HTML reader and a deliberately closed selector subset.
 *
 * A JSON definition names a path and a transform from closed sets (`path.ts`).
 * An HTML site needs a way to reach a results table and its cells, and the same
 * rule has to hold: this module understands the markup a results page actually
 * uses, and exactly the selector grammar documented on `selectorProblem`, and
 * refuses every other selector by name. There is no CSS engine here on purpose.
 * `*`, pseudo-classes, sibling combinators and groups are refused rather than
 * approximated, because a selector that quietly matched the wrong cell would
 * produce a release with the wrong size or seeders — worse than a definition
 * that does not load.
 *
 * The tokenizer is iterative, not recursive: a search page is untrusted input,
 * so nesting depth must never become call-stack depth. It is also single-pass;
 * every scan advances the source index past what it consumed, so a pathological
 * document cannot turn the reader quadratic. The tree keeps two views of text:
 * `text` is the aggregate the public shape promises, and an ordered part list
 * (module-private, so it does not leak into the data shape) records whether a
 * run of text came before or after a child. Without the second view,
 * `<td>a<b>b</b>c</td>` could not answer `textContent` in document order.
 */

import { IndexerError } from "../types.js";

/**
 * A parser limit, not an operator bound: a results page with more elements than
 * this is not a page a selector can usefully answer, and every element is memory
 * a hostile document chooses for us. The byte cap that usually arrives first is
 * `http.maxXmlBytes`; this is the backstop for a compact document that expands
 * into millions of tiny nodes.
 */
const HTML_MAX_NODES = 65_536;

export interface HtmlNode {
  /** Lower-cased tag name; the synthetic document root is "#root". */
  readonly tag: string;
  /** Lower-cased attribute names; values decoded, quotes removed. */
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: readonly HtmlNode[];
  /** Text directly inside this node (not its children), entities decoded, not collapsed. */
  readonly text: string;
}

interface MutableNode {
  tag: string;
  attrs: Record<string, string>;
  children: MutableNode[];
  text: string;
}

/** A text run or a child element, in source order. */
type OrderedPart = string | HtmlNode;

/**
 * Parser-produced nodes carry their interleaving here. A hand-built `HtmlNode`
 * has no entry, and `textContent` falls back to its direct text followed by its
 * children — the most a single aggregate string can say.
 */
const orderedParts = new WeakMap<object, OrderedPart[]>();

const VOID_TAGS = new Set([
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

const RAW_TEXT_TAGS = new Set(["script", "style"]);

/**
 * Tags around which `textContent` inserts one space. HTML has no layout in this
 * reader, so "a block boundary" is a fixed list of elements whose text would
 * otherwise run into a neighbour's (cells, list items, paragraphs), plus `br`
 * and `hr`, which are explicit breaks rather than block boxes. Inline elements
 * are deliberately absent: `<span>a</span><span>b</span>` is the word `ab`.
 */
const TEXT_BOUNDARY_TAGS = new Set([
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

function createNode(tag: string, attrs: Record<string, string>): MutableNode {
  const node: MutableNode = { tag, attrs, children: [], text: "" };
  orderedParts.set(node, []);
  return node;
}

function appendText(node: MutableNode, raw: string, decode: boolean): void {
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

function appendChild(parent: MutableNode, child: MutableNode): void {
  parent.children.push(child);
  orderedParts.get(parent)?.push(child);
}

/** ASCII whitespace as HTML defines it; NBSP is content, not a separator. */
function isSpaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

/** Characters this reader accepts in a tag name. */
function isTagNameCode(code: number): boolean {
  return (
    isAsciiLetter(code) ||
    isAsciiDigit(code) ||
    code === 45 || // -
    code === 95 || // _
    code === 58 // :
  );
}

function isNameCode(code: number): boolean {
  return isAsciiLetter(code) || isAsciiDigit(code) || code === 45 || code === 95;
}

/** Lower-cased, tags are compared ASCII-case-insensitively without copying. */
function matchesTagAt(source: string, index: number, lowerName: string): boolean {
  for (let offset = 0; offset < lowerName.length; offset += 1) {
    const code = source.charCodeAt(index + offset);
    const actual = code >= 65 && code <= 90 ? code + 32 : code;
    if (actual !== lowerName.charCodeAt(offset)) return false;
  }
  return true;
}

/**
 * Decode the entity set a results table actually carries. Unknown entities stay
 * literal on purpose: silently dropping an ampersand from a title is a fact the
 * interpreter would then hand to the release mapper as if the site had written it.
 */
function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(
    /&(?:#(?:[xX]([0-9a-fA-F]{1,6})|([0-9]{1,7}))|(amp|lt|gt|quot|apos|nbsp));/g,
    (match: string, hex: string | undefined, decimal: string | undefined, named: string | undefined) => {
      if (named !== undefined) {
        switch (named) {
          case "amp":
            return "&";
          case "lt":
            return "<";
          case "gt":
            return ">";
          case "quot":
            return '"';
          case "apos":
            return "'";
          default:
            // `&nbsp;` is the only remaining alternative in the pattern.
            return "\u00A0";
        }
      }
      const digits = hex ?? decimal;
      if (digits === undefined) return match;
      const code = Number.parseInt(digits, hex === undefined ? 10 : 16);
      if (
        !Number.isFinite(code) ||
        code === 0 ||
        code > 0x10ffff ||
        (code >= 0xd800 && code <= 0xdfff)
      ) {
        // A numeric reference to anything but a Unicode scalar is a parse error;
        // the replacement character is the defined recovery and keeps lengths sane.
        return "\uFFFD";
      }
      return String.fromCodePoint(code);
    },
  );
}

interface OpenTag {
  readonly name: string;
  readonly attrs: Record<string, string>;
  /** Index just past the closing `>`, or the source length at EOF. */
  readonly end: number;
  readonly selfClosing: boolean;
}

function readOpenTag(source: string, start: number): OpenTag | null {
  let index = start + 1;
  const nameStart = index;
  while (index < source.length && isTagNameCode(source.charCodeAt(index))) index += 1;
  if (index === nameStart) return null;
  const name = source.slice(nameStart, index).toLowerCase();

  const attrs: Record<string, string> = {};
  let selfClosing = false;

  while (index < source.length) {
    while (index < source.length && isSpaceCode(source.charCodeAt(index))) index += 1;
    if (index >= source.length) break;

    const char = source[index];
    if (char === ">") {
      index += 1;
      break;
    }
    if (char === "/") {
      if (source[index + 1] === ">") {
        selfClosing = true;
        index += 2;
        break;
      }
      // A slash that is not `/>` is a stray token; dropping it is what an HTML
      // tokenizer does, and refusing the whole page over it would be worse.
      index += 1;
      continue;
    }

    const attrStart = index;
    while (index < source.length) {
      const code = source.charCodeAt(index);
      if (isSpaceCode(code)) break;
      const next = source[index];
      if (next === "=" || next === ">" || next === "/" || next === "<") break;
      index += 1;
    }
    if (index === attrStart) {
      // A malformed name cannot be consumed as one; move past it so the loop
      // always advances and an odd page cannot trap the reader.
      index += 1;
      continue;
    }
    const attrName = source.slice(attrStart, index).toLowerCase();

    while (index < source.length && isSpaceCode(source.charCodeAt(index))) index += 1;

    let value = "";
    if (source[index] === "=") {
      index += 1;
      while (index < source.length && isSpaceCode(source.charCodeAt(index))) index += 1;
      const quote = source[index];
      if (quote === '"' || quote === "'") {
        index += 1;
        const valueStart = index;
        while (index < source.length && source[index] !== quote) index += 1;
        value = source.slice(valueStart, index);
        // Unterminated quotes run to EOF; the tag is then closed by EOF rather
        // than inventing a quote and swallowing markup that follows.
        if (index < source.length) index += 1;
      } else {
        const valueStart = index;
        while (index < source.length) {
          const code = source.charCodeAt(index);
          if (isSpaceCode(code) || source[index] === ">") break;
          index += 1;
        }
        value = source.slice(valueStart, index);
      }
    }

    // First occurrence wins: a page that repeats an attribute is ambiguous, and
    // picking the later value would let injected markup override the first one.
    if (attrName.length > 0 && !Object.hasOwn(attrs, attrName)) {
      attrs[attrName] = decodeEntities(value);
    }
  }

  return { name, attrs, end: index, selfClosing };
}

interface CloseTag {
  readonly name: string;
  readonly end: number;
}

function readCloseTag(source: string, start: number): CloseTag {
  let index = start + 2;
  const nameStart = index;
  while (index < source.length && isTagNameCode(source.charCodeAt(index))) index += 1;
  const name = source.slice(nameStart, index).toLowerCase();
  const gt = source.indexOf(">", index);
  return { name, end: gt === -1 ? source.length : gt + 1 };
}

interface RawClose {
  /** Where the raw text stops (the `<` of the closing tag). */
  readonly contentEnd: number;
  /** Index just past the closing tag. */
  readonly next: number;
}

function findRawClose(source: string, from: number, name: string): RawClose | null {
  let index = from;
  while (index < source.length) {
    const lt = source.indexOf("<", index);
    if (lt === -1) return null;
    if (source.charCodeAt(lt + 1) === 47 && matchesTagAt(source, lt + 2, name)) {
      const afterName = lt + 2 + name.length;
      const code = source.charCodeAt(afterName);
      if (afterName >= source.length || code === 62 || code === 47 || isSpaceCode(code)) {
        const gt = source.indexOf(">", afterName);
        return { contentEnd: lt, next: gt === -1 ? source.length : gt + 1 };
      }
    }
    index = lt + 1;
  }
  return null;
}

/**
 * Tokenize and build the tree. Every branch consumes at least one character, and
 * open elements live on an explicit stack, so neither depth nor input oddity can
 * overflow the call stack.
 */
export function parseHtml(source: string): HtmlNode {
  const root = createNode("#root", {});
  const stack: MutableNode[] = [root];
  /** tag → ascending stack indexes of open elements, for O(1) nearest-ancestor close. */
  const openByName = new Map<string, number[]>();
  let current = root;
  let index = 0;
  let nodes = 1;

  const popTo = (target: number): void => {
    while (stack.length > target) {
      const popped = stack.pop();
      if (popped === undefined) break;
      openByName.get(popped.tag)?.pop();
    }
    const top = stack[stack.length - 1];
    if (top !== undefined) current = top;
  };

  while (index < source.length) {
    const lt = source.indexOf("<", index);
    if (lt === -1) {
      appendText(current, source.slice(index), true);
      break;
    }
    if (lt > index) appendText(current, source.slice(index, lt), true);

    const next = source.charCodeAt(lt + 1);

    if (next === 33) {
      // `<!-- … -->` is skipped whole; any other `<!…>` (doctype, declaration)
      // ends at the next `>`, which is all a doctype needs.
      if (source.startsWith("<!--", lt)) {
        const close = source.indexOf("-->", lt + 4);
        index = close === -1 ? source.length : close + 3;
      } else {
        const gt = source.indexOf(">", lt + 2);
        index = gt === -1 ? source.length : gt + 1;
      }
      continue;
    }

    if (next === 63) {
      const close = source.indexOf("?>", lt + 2);
      if (close === -1) {
        const gt = source.indexOf(">", lt + 2);
        index = gt === -1 ? source.length : gt + 1;
      } else {
        index = close + 2;
      }
      continue;
    }

    if (next === 47) {
      const closeTag = readCloseTag(source, lt);
      index = closeTag.end;
      // Void elements are never open, so a stray `</br>` falls through here as
      // an unmatched close and is ignored, as any unmatched close is.
      const list = openByName.get(closeTag.name);
      const target = list?.[list.length - 1];
      if (target !== undefined) popTo(target);
      continue;
    }

    if (isAsciiLetter(next)) {
      const openTag = readOpenTag(source, lt);
      if (openTag === null) {
        appendText(current, "<", false);
        index = lt + 1;
        continue;
      }
      nodes += 1;
      if (nodes > HTML_MAX_NODES) {
        throw new IndexerError(
          "invalid-response",
          `html: the document has more than ${HTML_MAX_NODES} elements`,
        );
      }
      const node = createNode(openTag.name, openTag.attrs);
      appendChild(current, node);
      index = openTag.end;

      if (openTag.selfClosing || VOID_TAGS.has(openTag.name)) continue;

      if (RAW_TEXT_TAGS.has(openTag.name)) {
        const raw = findRawClose(source, index, openTag.name);
        const contentEnd = raw === null ? source.length : raw.contentEnd;
        // Script and style content is raw text: entities are not decoded there,
        // matching what the browser's script engine would see.
        appendText(node, source.slice(index, contentEnd), false);
        index = raw === null ? source.length : raw.next;
        continue;
      }

      stack.push(node);
      const list = openByName.get(openTag.name) ?? [];
      list.push(stack.length - 1);
      openByName.set(openTag.name, list);
      current = node;
      continue;
    }

    // A `<` that does not start markup is text, not an error: `1 < 2` is a page.
    appendText(current, "<", false);
    index = lt + 1;
  }

  return root;
}

interface AttributeTest {
  readonly name: string;
  readonly operator: "exists" | "equals" | "prefix" | "suffix" | "contains";
  readonly value: string;
}

interface CompoundSelector {
  readonly tag: string | null;
  readonly classes: readonly string[];
  readonly id: string | null;
  readonly attributes: readonly AttributeTest[];
}

type Combinator = "descendant" | "child";

interface ParsedSelector {
  readonly compounds: readonly CompoundSelector[];
  readonly combinators: readonly Combinator[];
}

type ParseResult =
  | { readonly ok: true; readonly selector: ParsedSelector }
  | { readonly ok: false; readonly problem: string };

function skipSpaces(text: string, from: number): number {
  let index = from;
  while (index < text.length && isSpaceCode(text.charCodeAt(index))) index += 1;
  return index;
}

function pseudoProblem(text: string, index: number): string {
  let end = index + 1;
  while (end < text.length && isNameCode(text.charCodeAt(end))) end += 1;
  if (text[end] === "(") {
    const close = text.indexOf(")", end + 1);
    if (close !== -1) end = close + 1;
  }
  const found = text.slice(index, Math.min(end, index + 40));
  return `Pseudo-classes are not supported (found "${found}").`;
}

function unsupportedStart(text: string, index: number): string | null {
  if (index >= text.length) return "The selector has an empty compound selector.";
  const char = text[index];
  if (char === "*") return 'The universal selector "*" is not supported.';
  if (char === ":") return pseudoProblem(text, index);
  if (char === "+" || char === "~") {
    return `Sibling combinators are not supported (found "${char}").`;
  }
  if (char === ",") return 'Selector groups are not supported (found ",").';
  if (char === "!") return 'The "!" token is not supported in a selector.';
  if (char === ">") return "The selector has an empty compound selector.";
  return null;
}

function isAttributeNameCode(code: number): boolean {
  return isNameCode(code) || code === 58; // colon, for xml:lang-shaped names
}

function parseAttribute(
  text: string,
  start: number,
):
  | { readonly ok: true; readonly test: AttributeTest; readonly next: number }
  | { readonly ok: false; readonly problem: string } {
  const unterminated = 'The attribute selector is missing its closing "]".';
  let index = skipSpaces(text, start + 1);
  if (index >= text.length) return { ok: false, problem: unterminated };

  const nameStart = index;
  while (index < text.length && isAttributeNameCode(text.charCodeAt(index))) index += 1;
  const name = text.slice(nameStart, index).toLowerCase();
  if (name.length === 0) {
    return {
      ok: false,
      problem: `The selector contains an unsupported character "${text[index] ?? ""}" in an attribute selector.`,
    };
  }

  index = skipSpaces(text, index);
  if (index >= text.length) return { ok: false, problem: unterminated };
  if (text[index] === "]") {
    return {
      ok: true,
      test: { name, operator: "exists", value: "" },
      next: index + 1,
    };
  }

  const char = text[index];
  const following = text[index + 1];
  let operator: AttributeTest["operator"];
  if (char === "~" && following === "=") {
    return { ok: false, problem: 'The "~=" attribute operator is not supported.' };
  }
  if (char === "|" && following === "=") {
    return { ok: false, problem: 'The "|=" attribute operator is not supported.' };
  }
  if (char === "^" && following === "=") {
    operator = "prefix";
    index += 2;
  } else if (char === "$" && following === "=") {
    operator = "suffix";
    index += 2;
  } else if (char === "*" && following === "=") {
    operator = "contains";
    index += 2;
  } else if (char === "=") {
    operator = "equals";
    index += 1;
  } else if (char === "!") {
    return { ok: false, problem: 'The "!" token is not supported in a selector.' };
  } else {
    return {
      ok: false,
      problem: `The selector has an unsupported character "${char ?? ""}" after an attribute name.`,
    };
  }

  index = skipSpaces(text, index);
  if (index >= text.length) return { ok: false, problem: unterminated };

  const quote = text[index];
  let value: string;
  if (quote === '"' || quote === "'") {
    const close = text.indexOf(quote, index + 1);
    if (close === -1) {
      return { ok: false, problem: "The quoted attribute value is missing its closing quote." };
    }
    value = text.slice(index + 1, close);
    index = close + 1;
  } else {
    const valueStart = index;
    while (index < text.length) {
      const code = text.charCodeAt(index);
      if (isSpaceCode(code) || text[index] === "]") break;
      index += 1;
    }
    value = text.slice(valueStart, index);
    if (value.length === 0) {
      return { ok: false, problem: "A bare attribute value must not be empty." };
    }
    // A bare value ending at one of these characters was almost certainly meant
    // to be quoted; reading it as part of the value is how a selector silently
    // means something other than what its author wrote.
    for (const forbidden of [">", "[", "]", "#", "."]) {
      if (value.includes(forbidden)) {
        return {
          ok: false,
          problem: `A bare attribute value may not contain "${forbidden}"; quote the value.`,
        };
      }
    }
  }

  index = skipSpaces(text, index);
  if (index >= text.length) return { ok: false, problem: unterminated };
  if (text[index] !== "]") return { ok: false, problem: unterminated };

  return { ok: true, test: { name, operator, value }, next: index + 1 };
}

function parseCompound(
  text: string,
  start: number,
):
  | { readonly ok: true; readonly compound: CompoundSelector; readonly next: number }
  | { readonly ok: false; readonly problem: string } {
  let index = start;
  let tag: string | null = null;
  const classes: string[] = [];
  let id: string | null = null;
  const attributes: AttributeTest[] = [];
  let consumed = false;

  while (index < text.length) {
    const char = text[index];
    if (char === undefined) break;

    if (char === ".") {
      index += 1;
      const nameStart = index;
      while (index < text.length && isNameCode(text.charCodeAt(index))) index += 1;
      if (index === nameStart) {
        return { ok: false, problem: "A class selector needs a name after \".\"." };
      }
      classes.push(text.slice(nameStart, index));
      consumed = true;
      continue;
    }

    if (char === "#") {
      index += 1;
      const nameStart = index;
      while (index < text.length && isNameCode(text.charCodeAt(index))) index += 1;
      if (index === nameStart) {
        return { ok: false, problem: "An id selector needs a name after \"#\"." };
      }
      id = text.slice(nameStart, index);
      consumed = true;
      continue;
    }

    if (char === "[") {
      const parsed = parseAttribute(text, index);
      if (!parsed.ok) return parsed;
      attributes.push(parsed.test);
      index = parsed.next;
      consumed = true;
      continue;
    }

    if (isAsciiLetter(text.charCodeAt(index))) {
      // The tag, when present, comes first. Anything after a class, id or
      // attribute is a new token, and the top level reports it.
      if (tag !== null || classes.length > 0 || id !== null || attributes.length > 0) break;
      let end = index + 1;
      while (end < text.length && isNameCode(text.charCodeAt(end))) end += 1;
      tag = text.slice(index, end).toLowerCase();
      index = end;
      consumed = true;
      continue;
    }

    break;
  }

  if (!consumed) return { ok: false, problem: "The selector has an empty compound selector." };
  return { ok: true, compound: { tag, classes, id, attributes }, next: index };
}

function parseSelectorText(text: string): ParseResult {
  if (typeof text !== "string" || text.trim().length === 0) {
    return { ok: false, problem: "The selector is empty." };
  }

  const compounds: CompoundSelector[] = [];
  const combinators: Combinator[] = [];
  let index = skipSpaces(text, 0);

  const leading = unsupportedStart(text, index);
  if (leading !== null) return { ok: false, problem: leading };

  while (true) {
    const parsed = parseCompound(text, index);
    if (!parsed.ok) return parsed;
    compounds.push(parsed.compound);
    index = parsed.next;

    let sawSpace = false;
    while (index < text.length && isSpaceCode(text.charCodeAt(index))) {
      index += 1;
      sawSpace = true;
    }
    if (index >= text.length) break;

    const char = text[index];
    let combinator: Combinator;
    if (char === ">") {
      index = skipSpaces(text, index + 1);
      if (index >= text.length) {
        return { ok: false, problem: 'The selector ends with ">".' };
      }
      combinator = "child";
    } else {
      // `*`, `+`/`~`, `,`, `:` and `!` are named in the one table
      // `unsupportedStart` owns, so the leading and mid-selector refusals cannot
      // drift apart.
      const refused = unsupportedStart(text, index);
      if (refused !== null) return { ok: false, problem: refused };
      if (sawSpace) {
        combinator = "descendant";
      } else {
        return {
          ok: false,
          problem: `The selector contains an unsupported character "${char ?? ""}".`,
        };
      }
    }

    const nextProblem = unsupportedStart(text, index);
    if (nextProblem !== null) return { ok: false, problem: nextProblem };
    combinators.push(combinator);
  }

  return { ok: true, selector: { compounds, combinators } };
}

/**
 * `null` when `selector` is in the closed subset; otherwise one sentence naming
 * the unsupported part. `selectAll` turns the same sentence into a `TypeError`,
 * so a definition validator and a caller see the same reason.
 *
 * Supported: compounds of tag, `.class`, `#id` and `[attr]` tests with
 * presence, `=`, `^=`, `$=` and `*=`; descendant (whitespace) and child (`>`)
 * combinators. Tag and attribute names match case-insensitively; class and id
 * values match case-sensitively.
 */
export function selectorProblem(selector: string): string | null {
  const parsed = parseSelectorText(selector);
  return parsed.ok ? null : parsed.problem;
}

function matchesCompound(node: HtmlNode, compound: CompoundSelector): boolean {
  if (compound.tag !== null && node.tag !== compound.tag) return false;

  if (compound.id !== null) {
    const id = Object.hasOwn(node.attrs, "id") ? node.attrs["id"] : undefined;
    if (id !== compound.id) return false;
  }

  if (compound.classes.length > 0) {
    const classValue = Object.hasOwn(node.attrs, "class") ? node.attrs["class"] : undefined;
    if (classValue === undefined) return false;
    // Class tokens are separated by ASCII whitespace, as HTML defines them.
    const present = classValue.split(/[ \t\n\f\r]+/);
    for (const required of compound.classes) {
      if (!present.includes(required)) return false;
    }
  }

  for (const test of compound.attributes) {
    if (!Object.hasOwn(node.attrs, test.name)) return false;
    if (test.operator === "exists") continue;
    const value = node.attrs[test.name] ?? "";
    switch (test.operator) {
      case "equals":
        if (value !== test.value) return false;
        break;
      case "prefix":
        if (!value.startsWith(test.value)) return false;
        break;
      case "suffix":
        if (!value.endsWith(test.value)) return false;
        break;
      case "contains":
        if (!value.includes(test.value)) return false;
        break;
    }
  }

  return true;
}

function buildParentMap(root: HtmlNode): Map<HtmlNode, HtmlNode | null> {
  const parents = new Map<HtmlNode, HtmlNode | null>();
  const stack: Array<readonly [HtmlNode, HtmlNode]> = [];
  for (let index = root.children.length - 1; index >= 0; index -= 1) {
    const child = root.children[index];
    if (child !== undefined) stack.push([child, root]);
  }
  while (stack.length > 0) {
    const item = stack.pop();
    if (item === undefined) break;
    const [node, parent] = item;
    parents.set(node, parent);
    for (let index = node.children.length - 1; index >= 0; index -= 1) {
      const child = node.children[index];
      if (child !== undefined) stack.push([child, node]);
    }
  }
  return parents;
}

function matchesSelector(
  node: HtmlNode,
  selector: ParsedSelector,
  parents: ReadonlyMap<HtmlNode, HtmlNode | null>,
): boolean {
  const lastIndex = selector.compounds.length - 1;
  const last = selector.compounds[lastIndex];
  if (last === undefined || !matchesCompound(node, last)) return false;

  let current = node;
  for (let index = lastIndex; index > 0; index -= 1) {
    const compound = selector.compounds[index - 1];
    if (compound === undefined) return false;
    const combinator = selector.combinators[index - 1];

    if (combinator === "child") {
      const parent = parents.get(current);
      if (parent === undefined || parent === null || !matchesCompound(parent, compound)) {
        return false;
      }
      current = parent;
      continue;
    }

    let parent = parents.get(current);
    if (parent === undefined) return false;
    while (parent !== null && !matchesCompound(parent, compound)) {
      parent = parents.get(parent) ?? null;
    }
    if (parent === null) return false;
    current = parent;
  }
  return true;
}

/**
 * The nodes under `root` (never `root` itself) that `selector` matches, in
 * document order. An unsupported selector throws `TypeError` rather than
 * returning an empty list, because an empty list is a valid answer to a
 * well-formed selector and the two must not be confused.
 */
export function selectAll(root: HtmlNode, selector: string): readonly HtmlNode[] {
  const parsed = parseSelectorText(selector);
  if (!parsed.ok) throw new TypeError(parsed.problem);

  const parents = buildParentMap(root);
  const matches: HtmlNode[] = [];
  const stack: HtmlNode[] = [];
  for (let index = root.children.length - 1; index >= 0; index -= 1) {
    const child = root.children[index];
    if (child !== undefined) stack.push(child);
  }

  while (stack.length > 0) {
    const node = stack.pop();
    if (node === undefined) break;
    if (matchesSelector(node, parsed.selector, parents)) matches.push(node);
    for (let index = node.children.length - 1; index >= 0; index -= 1) {
      const child = node.children[index];
      if (child !== undefined) stack.push(child);
    }
  }

  return matches;
}

export function selectFirst(root: HtmlNode, selector: string): HtmlNode | null {
  const matches = selectAll(root, selector);
  return matches[0] ?? null;
}

interface TextFrame {
  readonly parts: readonly OrderedPart[];
  index: number;
  readonly closeSpace: boolean;
}

function partsOf(node: HtmlNode): readonly OrderedPart[] {
  const stored = orderedParts.get(node);
  if (stored !== undefined) return stored;
  // Hand-built node: the aggregate text is all the shape preserves, so emit it
  // before the children. Parser nodes never take this branch.
  return [node.text, ...node.children];
}

/**
 * All descendant text in document order, whitespace-collapsed and trimmed.
 *
 * A space is inserted at a fixed set of block boundaries (`TEXT_BOUNDARY_TAGS`)
 * so `<td>a</td><td>b</td>` reads `a b` rather than `ab`; inline elements get no
 * separator, so `<span>a</span><span>b</span>` stays `ab`. Text runs and child
 * elements are interleaved in source order for parser-produced nodes.
 */
export function textContent(node: HtmlNode): string {
  const output: string[] = [];
  const stack: TextFrame[] = [{ parts: partsOf(node), index: 0, closeSpace: false }];

  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    if (frame === undefined) break;
    if (frame.index >= frame.parts.length) {
      stack.pop();
      if (frame.closeSpace) output.push(" ");
      continue;
    }

    const part = frame.parts[frame.index];
    frame.index += 1;
    if (part === undefined) continue;
    if (typeof part === "string") {
      output.push(part);
      continue;
    }

    const boundary = TEXT_BOUNDARY_TAGS.has(part.tag);
    if (boundary) output.push(" ");
    stack.push({ parts: partsOf(part), index: 0, closeSpace: boundary });
  }

  return output.join("").replace(/\s+/g, " ").trim();
}
