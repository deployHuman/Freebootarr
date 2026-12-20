/**
 * Lenient entity decoding: one decoder for the three places that read text out
 * of untrusted non-XML payloads (HTML results, NFO sidecars, rTorrent replies).
 *
 * None of them may reject a document over a stray ampersand: an unknown named
 * entity is left exactly as written, and a numeric reference is decoded only
 * when it names a Unicode scalar. What differs between callers is which names
 * are real (`&nbsp;` is HTML's, not the others'), whether names are folded
 * case-insensitively, and what an out-of-range numeric reference becomes — the
 * HTML tree replaces it with U+FFFD, the others keep the original text so
 * nothing is lost or silently invented.
 *
 * `indexers/xml.ts` stays strict and only borrows the named table and the
 * scalar check.
 */

export const NAMED_ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
});

/** The five XML names plus the one HTML name that is not also XML's. */
export const HTML_NAMED_ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  ...NAMED_ENTITIES,
  nbsp: "\u00A0",
});

export type InvalidCodePointRecovery = "replacement" | "original";

export interface EntityDigitBounds {
  readonly decimal: number;
  readonly hex: number;
}

export interface DecodeEntitiesOptions {
  /** Named entity table; defaults to the XML core five. */
  readonly named?: Readonly<Record<string, string>>;
  /** Match names without regard to ASCII case. */
  readonly caseInsensitive?: boolean;
  /** What a numeric reference outside Unicode scalar values becomes. */
  readonly invalidCodePoint?: InvalidCodePointRecovery;
  /** Longest numeric reference accepted; a longer one is left literal. */
  readonly maxDigits?: EntityDigitBounds;
}

export function isUnicodeScalar(code: number): boolean {
  return (
    Number.isInteger(code) &&
    code > 0 &&
    code <= 0x10ffff &&
    !(code >= 0xd800 && code <= 0xdfff)
  );
}

function isAsciiDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

function isAsciiHexDigit(code: number): boolean {
  return isAsciiDigit(code) || (code >= 0x41 && code <= 0x46) || (code >= 0x61 && code <= 0x66);
}

function isAsciiLetter(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isNameChar(code: number): boolean {
  return isAsciiLetter(code) || isAsciiDigit(code);
}

interface DecodedReference {
  readonly value: string;
  readonly next: number;
}

function decodeReference(
  text: string,
  amp: number,
  named: Readonly<Record<string, string>>,
  caseInsensitive: boolean,
  invalid: InvalidCodePointRecovery,
  maxDigits: EntityDigitBounds | undefined,
): DecodedReference | null {
  let cursor = amp + 1;
  if (text.charCodeAt(cursor) === 0x23) {
    cursor += 1;
    const marker = text[cursor];
    const hex = marker === "x" || marker === "X";
    if (hex) cursor += 1;
    const start = cursor;
    while (cursor < text.length) {
      const code = text.charCodeAt(cursor);
      if (isAsciiDigit(code) || (hex && isAsciiHexDigit(code))) cursor += 1;
      else break;
    }
    if (cursor === start || text[cursor] !== ";") return null;
    const digits = text.slice(start, cursor);
    const limit = maxDigits === undefined ? Infinity : hex ? maxDigits.hex : maxDigits.decimal;
    if (digits.length > limit) return null;
    const code = Number.parseInt(digits, hex ? 16 : 10);
    const value = isUnicodeScalar(code)
      ? String.fromCodePoint(code)
      : invalid === "replacement"
        ? "\uFFFD"
        : text.slice(amp, cursor + 1);
    return { value, next: cursor + 1 };
  }

  if (!isAsciiLetter(text.charCodeAt(cursor))) return null;
  const start = cursor;
  cursor += 1;
  while (cursor < text.length && isNameChar(text.charCodeAt(cursor))) cursor += 1;
  if (text[cursor] !== ";") return null;
  const name = text.slice(start, cursor);
  const key = caseInsensitive ? name.toLowerCase() : name;
  const replacement = Object.hasOwn(named, key) ? named[key] : undefined;
  if (replacement === undefined) {
    return { value: text.slice(amp, cursor + 1), next: cursor + 1 };
  }
  return { value: replacement, next: cursor + 1 };
}

export function decodeEntities(text: string, options: DecodeEntitiesOptions = {}): string {
  if (!text.includes("&")) return text;
  const named = options.named ?? NAMED_ENTITIES;
  const caseInsensitive = options.caseInsensitive ?? false;
  const invalid = options.invalidCodePoint ?? "original";
  const maxDigits = options.maxDigits;

  let out = "";
  let index = 0;
  while (index < text.length) {
    const amp = text.indexOf("&", index);
    if (amp < 0) {
      out += text.slice(index);
      break;
    }
    out += text.slice(index, amp);
    const decoded = decodeReference(text, amp, named, caseInsensitive, invalid, maxDigits);
    if (decoded === null) {
      out += "&";
      index = amp + 1;
      continue;
    }
    out += decoded.value;
    index = decoded.next;
  }
  return out;
}
