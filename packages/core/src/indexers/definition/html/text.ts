/**
 * Aggregate text extraction over the node tree, in document order with the
 * fixed block-boundary spacing the reader promises.
 */

import { TEXT_BOUNDARY_TAGS, partsOf, type HtmlNode, type OrderedPart } from "./nodes.js";

interface TextFrame {
  readonly parts: readonly OrderedPart[];
  index: number;
  readonly closeSpace: boolean;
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
