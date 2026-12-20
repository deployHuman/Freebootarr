/**
 * Text, entity and numeric helpers shared by NFO parsing and metadata reads.
 *
 * Every helper is pure and bounded: a malformed entity, an overlong integer or
 * a control character is rejected here rather than leaking into a card.
 */

import { displaySafe } from "../../text/names.js";

const NAMED_ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
});

const CDATA_OPEN = "<![CDATA[";
const CDATA_CLOSE = "]]>";

function warning(message: string): string {
  return `local metadata: ${message}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, reference: string) => {
    if (reference.startsWith("#x") || reference.startsWith("#X")) {
      const code = Number.parseInt(reference.slice(2), 16);
      return isCodePoint(code) ? String.fromCodePoint(code) : whole;
    }
    if (reference.startsWith("#")) {
      const code = Number.parseInt(reference.slice(1), 10);
      return isCodePoint(code) ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[reference.toLowerCase()] ?? whole;
  });
}

function isCodePoint(value: number): boolean {
  return Number.isInteger(value) && value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff);
}

/** Strip one wrapping CDATA section, or decode the entities of a plain value. */
function cleanValue(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.startsWith(CDATA_OPEN) &&
    trimmed.endsWith(CDATA_CLOSE) &&
    trimmed.length >= CDATA_OPEN.length + CDATA_CLOSE.length
  ) {
    return trimmed.slice(CDATA_OPEN.length, trimmed.length - CDATA_CLOSE.length);
  }
  return decodeEntities(trimmed);
}

function displayText(value: string | null): string | null {
  if (value === null) return null;
  const safe = displaySafe(value);
  return safe.length > 0 ? safe : null;
}

/** Overviews and dates may be paragraphs; collapse whitespace instead of replacing it. */
function plainText(value: string | null): string | null {
  if (value === null) return null;
  const safe = value
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return safe.length > 0 ? safe : null;
}

function leadingInteger(value: string | null): number | null {
  if (value === null) return null;
  const match = /^(\d{1,9})/.exec(value.trim());
  if (match?.[1] === undefined) return null;
  const number = Number(match[1]);
  return Number.isInteger(number) ? number : null;
}

function boundedInteger(value: string | null, minimum: number, maximum: number): number | null {
  const number = leadingInteger(value);
  return number !== null && number >= minimum && number <= maximum ? number : null;
}

function parseYear(value: string | null): number | null {
  return boundedInteger(value, 1800, 2200);
}

function runtimeMinutes(value: string | null): number | null {
  const number = leadingInteger(value);
  return number !== null && number > 0 && number <= 10_080 ? number : null;
}

export {
  boundedInteger,
  cleanValue,
  decodeEntities,
  displayText,
  escapeRegExp,
  leadingInteger,
  parseYear,
  plainText,
  runtimeMinutes,
  warning,
};
