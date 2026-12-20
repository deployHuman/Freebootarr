/**
 * The iterative tree builder: one single-pass scan of the source over an
 * explicit stack, so neither nesting depth nor malformed markup becomes
 * call-stack depth.
 */

import { IndexerError } from "../../types.js";
import {
  HTML_MAX_NODES,
  RAW_TEXT_TAGS,
  VOID_TAGS,
  appendChild,
  appendText,
  createNode,
  type HtmlNode,
  type MutableNode,
} from "./nodes.js";
import {
  findRawClose,
  isAsciiLetter,
  readCloseTag,
  readOpenTag,
} from "./scan.js";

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
