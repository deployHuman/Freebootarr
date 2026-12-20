/**
 * The restricted path reader and the closed transform registry.
 *
 * Both exist to keep a definition from being a language. A path is
 * `name` / `.name` / `[n]` and nothing else; a transform is a name from a fixed
 * list. The interpreter never evaluates a string from a definition.
 *
 * Every function here is pure and total: a missing path, a wrong type or a
 * transform that cannot read its input returns `null`, and the caller decides
 * whether that is a fallback, a skipped row or a refusal.
 */

import { foldKey } from "../../text/names.js";
import {
  DEFINITION_MAX_PATH_DEPTH,
  type DefinitionDateFormat,
  type DefinitionField,
  type DefinitionTransform,
} from "./types.js";

type Segment = { readonly kind: "key"; readonly name: string } | { readonly kind: "index"; readonly at: number };

/**
 * A key is an identifier or a slug. No `$`, because `$.a` is how a JSONPath query
 * announces itself and a definition is not a query language; no leading digit,
 * because `a.0b` reads as an index that is not one.
 */
const KEY = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/**
 * Parse a dotted path into segments, or `null` when it is not one.
 *
 * `a.b[0].c` is three segments plus an index. `a[]`, `a[-1]`, `a["x"]` and a
 * wildcard are all `null`: each of them is an expression, and an expression is
 * the first step towards an interpreter that evaluates definition text.
 */
export function parseDefinitionPath(text: string): readonly Segment[] | null {
  if (typeof text !== "string" || text.length === 0 || text.length > 512) return null;

  const segments: Segment[] = [];
  let index = 0;

  while (index < text.length) {
    if (segments.length >= DEFINITION_MAX_PATH_DEPTH * 2) return null;

    if (text[index] === ".") {
      // A doubled separator is a typo, not a synonym for one: `a..b` silently
      // reading as `a.b` is how an author's mistake survives a validation.
      if (index === 0 || text[index - 1] === ".") return null;
      index += 1;
      if (index >= text.length) return null;
      continue;
    }

    if (text[index] === "[") {
      const close = text.indexOf("]", index);
      if (close === -1) return null;
      const digits = text.slice(index + 1, close);
      if (!/^[0-9]{1,4}$/.test(digits)) return null;
      segments.push({ kind: "index", at: Number(digits) });
      index = close + 1;
      continue;
    }

    let end = index;
    while (end < text.length && text[end] !== "." && text[end] !== "[") end += 1;
    const name = text.slice(index, end);
    if (!KEY.test(name)) return null;
    segments.push({ kind: "key", name });
    index = end;
  }

  if (segments.length === 0) return null;
  // Depth counts *keys*, so `a.b[0].c` is three and a chain of eight is the cap.
  const keys = segments.filter((segment) => segment.kind === "key").length;
  return keys === 0 || keys > DEFINITION_MAX_PATH_DEPTH ? null : segments;
}

/** Walk a parsed path through a JSON value, or `null` when it does not reach one. */
export function readDefinitionPath(value: unknown, segments: readonly Segment[]): unknown {
  let current: unknown = value;
  for (const segment of segments) {
    if (segment.kind === "key") {
      if (typeof current !== "object" || current === null || Array.isArray(current)) return null;
      if (!Object.prototype.hasOwnProperty.call(current, segment.name)) return null;
      current = (current as Record<string, unknown>)[segment.name];
    } else {
      if (!Array.isArray(current) || segment.at >= current.length) return null;
      current = current[segment.at];
    }
  }
  return current;
}

/** A scalar as text, or `null` for a value that is not one. */
function asText(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return String(value);
  return null;
}

/** `"1.2 GB"`, `"1,234 MB"`, `"900 KiB"` → bytes. Binary units, as trackers mean them. */
export function parseSizeText(text: string): number | null {
  const match = /^\s*([0-9]+(?:\.[0-9]+)?)\s*([KMGTP]?)(i?)B?\s*$/i.exec(text);
  if (match === null) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return null;
  const exponent = ["", "K", "M", "G", "T", "P"].indexOf((match[2] ?? "").toUpperCase());
  if (exponent === -1) return null;
  return Math.round(amount * 1024 ** exponent);
}

const RFC_2822 = /^[A-Za-z]{3}, *[0-9]{1,2} [A-Za-z]{3} [0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2} *(?:[+-][0-9]{4}|GMT|UTC)$/;

/**
 * A date as ISO 8601, or `null`.
 *
 * The formats are an enumeration, not a pattern language: `ymd` is
 * `YYYY-MM-DD` and nothing else, so a definition cannot smuggle a parser in
 * through a format string.
 */
export function parseDateText(text: string, format: DefinitionDateFormat): string | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;

  if (format === "unix" || format === "unix-ms") {
    if (!/^-?[0-9]{1,15}$/.test(trimmed)) return null;
    const raw = Number(trimmed);
    const ms = format === "unix" ? raw * 1000 : raw;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }

  if (format === "ymd") {
    const match = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(trimmed);
    if (match === null) return null;
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    if (Number.isNaN(date.getTime())) return null;
    // Reject a rollover such as 2026-02-31, which `Date` would silently accept.
    return date.toISOString().slice(0, 10) === trimmed ? date.toISOString() : null;
  }

  if (format === "rfc2822") {
    if (!RFC_2822.test(trimmed)) return null;
    const date = new Date(trimmed);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }

  const date = new Date(trimmed);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Apply one field's transform to a raw value.
 *
 * `regex` is the only place a definition supplies a pattern, and it is used to
 * *read* one field of one row — never to build a request or choose a branch. The
 * input has already been capped by the response byte cap and the row cap, so a
 * pathological pattern can only be slow on a small string.
 */
export function transformValue(
  raw: unknown,
  transform: DefinitionTransform,
  field: Pick<DefinitionField, "pattern" | "format">,
): string | null {
  if (transform === "regex") {
    const text = asText(raw);
    if (text === null) return null;
    const pattern = field.pattern ?? "";
    let match: RegExpExecArray | null;
    try {
      match = new RegExp(pattern).exec(text);
    } catch {
      // A pattern that does not compile is refused at validation; reaching here
      // means the definition changed under a cached adapter, so treat it as no
      // value rather than throwing inside a search.
      return null;
    }
    if (match === null) return null;
    const captured = match[1] ?? match[0];
    return captured === undefined || captured.trim().length === 0 ? null : captured.trim();
  }

  const text = asText(raw);
  if (text === null) return null;

  switch (transform) {
    case "text":
      return text;
    case "fold":
      return foldKey(text);
    case "number": {
      const cleaned = text.replace(/[,_\s]/g, "");
      return /^-?[0-9]+(?:\.[0-9]+)?$/.test(cleaned) ? cleaned : null;
    }
    case "size": {
      const bytes = parseSizeText(text);
      return bytes === null ? null : String(bytes);
    }
    case "date":
      return parseDateText(text, field.format ?? "iso");
    default:
      return null;
  }
}

/**
 * A field's declared fallback, when it has one that is non-empty.
 *
 * An empty fallback is the same as none: a column that would be the empty string
 * is a row the caller skips, and skipping is spelled by returning `null`.
 */
export function fallbackOf(field: Pick<DefinitionField, "fallback">): string | null {
  return field.fallback !== undefined && field.fallback.length > 0 ? field.fallback : null;
}

/** Read one field out of a row: the path, then the transform, then the fallback. */
export function readField(row: unknown, field: DefinitionField): string | null {
  const segments = parseDefinitionPath(field.path);
  if (segments === null) return null;
  const raw = readDefinitionPath(row, segments);
  const transformed = transformValue(raw, field.transform ?? "text", field);
  if (transformed !== null && transformed.length > 0) return transformed;
  return fallbackOf(field);
}
