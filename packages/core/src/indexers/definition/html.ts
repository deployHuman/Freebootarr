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
 *
 * This file is the stable barrel. The reader lives in `html/`: entity decoding,
 * the tree shape and builder, the lexical scanners, the selector grammar and
 * its evaluator, and aggregate text extraction. Each piece has one home so the
 * tokenizer, the selectors and `textContent` cannot drift apart.
 */

export { type HtmlNode } from "./html/nodes.js";
export { parseHtml } from "./html/parse.js";
export { selectorProblem } from "./html/selector-parse.js";
export { selectAll, selectFirst } from "./html/selector-eval.js";
export { textContent } from "./html/text.js";
