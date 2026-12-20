/**
 * The lexical layer of the HTML reader: character classes, whitespace skipping
 * and the single-pass readers for open tags, close tags and raw-text closes.
 * Every reader advances past what it consumed and never recurses, so malformed
 * or hostile markup cannot trap or overflow the caller.
 */

import { decodeEntities } from "./entities.js";

/** ASCII whitespace as HTML defines it; NBSP is content, not a separator. */
export function isSpaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
}

export function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

export function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

/** Characters this reader accepts in a tag name. */
export function isTagNameCode(code: number): boolean {
  return (
    isAsciiLetter(code) ||
    isAsciiDigit(code) ||
    code === 45 || // -
    code === 95 || // _
    code === 58 // :
  );
}

export function isNameCode(code: number): boolean {
  return isAsciiLetter(code) || isAsciiDigit(code) || code === 45 || code === 95;
}

export function skipSpaces(text: string, from: number): number {
  let index = from;
  while (index < text.length && isSpaceCode(text.charCodeAt(index))) index += 1;
  return index;
}

/** Lower-cased, tags are compared ASCII-case-insensitively without copying. */
export function matchesTagAt(source: string, index: number, lowerName: string): boolean {
  for (let offset = 0; offset < lowerName.length; offset += 1) {
    const code = source.charCodeAt(index + offset);
    const actual = code >= 65 && code <= 90 ? code + 32 : code;
    if (actual !== lowerName.charCodeAt(offset)) return false;
  }
  return true;
}

export interface OpenTag {
  readonly name: string;
  readonly attrs: Record<string, string>;
  /** Index just past the closing `>`, or the source length at EOF. */
  readonly end: number;
  readonly selfClosing: boolean;
}

export function readOpenTag(source: string, start: number): OpenTag | null {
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

export interface CloseTag {
  readonly name: string;
  readonly end: number;
}

export function readCloseTag(source: string, start: number): CloseTag {
  let index = start + 2;
  const nameStart = index;
  while (index < source.length && isTagNameCode(source.charCodeAt(index))) index += 1;
  const name = source.slice(nameStart, index).toLowerCase();
  const gt = source.indexOf(">", index);
  return { name, end: gt === -1 ? source.length : gt + 1 };
}

export interface RawClose {
  /** Where the raw text stops (the `<` of the closing tag). */
  readonly contentEnd: number;
  /** Index just past the closing tag. */
  readonly next: number;
}

export function findRawClose(source: string, from: number, name: string): RawClose | null {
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
