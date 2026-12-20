/**
 * Selector evaluation over the node tree: compound matching, the parent map
 * that makes combinator walks iterative, and the document-order query entry
 * points.
 */

import type { HtmlNode } from "./nodes.js";
import { parseSelectorText, type CompoundSelector, type ParsedSelector } from "./selector-parse.js";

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
