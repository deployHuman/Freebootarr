/**
 * The selector grammar: parsing the closed selector subset and naming every
 * refusal in one sentence. The parser and the evaluator share the parsed shape,
 * and `selectorProblem` and `selectAll` share the refusal so a definition
 * validator and a caller see the same reason.
 */

import { isAsciiLetter, isNameCode, isSpaceCode, skipSpaces } from "./scan.js";

export interface AttributeTest {
  readonly name: string;
  readonly operator: "exists" | "equals" | "prefix" | "suffix" | "contains";
  readonly value: string;
}

export interface CompoundSelector {
  readonly tag: string | null;
  readonly classes: readonly string[];
  readonly id: string | null;
  readonly attributes: readonly AttributeTest[];
}

export type Combinator = "descendant" | "child";

export interface ParsedSelector {
  readonly compounds: readonly CompoundSelector[];
  readonly combinators: readonly Combinator[];
}

export type ParseResult =
  | { readonly ok: true; readonly selector: ParsedSelector }
  | { readonly ok: false; readonly problem: string };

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

export function parseSelectorText(text: string): ParseResult {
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
