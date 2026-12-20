/**
 * Reading one field out of one row.
 *
 * The response mode decides the reader: a JSON field names a path, an HTML field
 * names a selector, and validation has already refused a document whose shape
 * disagrees with its `response`. The transforms are the same registry for both.
 */

import { selectFirst, textContent, type HtmlNode } from "../html.js";
import {
  fallbackOf,
  parseDefinitionPath,
  readDefinitionPath,
  readField,
  transformValue,
} from "../path.js";
import type {
  DefinitionField,
  DefinitionFieldSpec,
  DefinitionSelectorField,
  DefinitionTemplateField,
} from "../types.js";

/**
 * One HTML field read out of one row.
 *
 * `attr` reads a link (`href`) or a tooltip; without it the cell's text is read.
 * The transforms are the same registry a JSON field uses — a size is still
 * `"1.2 GB"` in the cell and still becomes bytes through `size`.
 */
function readSelectorField(node: HtmlNode, field: DefinitionSelectorField): string | null {
  const match = selectFirst(node, field.selector);
  if (match === null) return fallbackOf(field);
  const raw =
    field.attr === undefined
      ? textContent(match)
      : (match.attrs[field.attr.toLowerCase()] ?? null);
  const transformed = transformValue(raw, field.transform ?? "text", field);
  if (transformed !== null && transformed.length > 0) return transformed;
  return fallbackOf(field);
}

/**
 * One templated field: `/download/{fid}/{filename}`.
 *
 * Each hole is read through the same restricted path reader a plain field uses,
 * and each value is encoded on its own, so a filename with a slash or a `?`
 * stays one path segment. A hole that does not resolve skips the row unless the
 * field declares a fallback.
 */
function readTemplateField(row: unknown, field: DefinitionTemplateField): string | null {
  let missing = false;
  const filled = field.template.replace(/\{([^}]*)\}/g, (_match, hole: string) => {
    const segments = parseDefinitionPath(hole.trim());
    const value = segments === null ? null : readDefinitionPath(row, segments);
    if (typeof value !== "string" && typeof value !== "number") {
      missing = true;
      return "";
    }
    return encodeURIComponent(String(value));
  });
  if (missing) {
    return fallbackOf(field);
  }
  return filled;
}

/**
 * One field out of one row, read the way the response mode declares.
 *
 * The two readers stay separate on purpose: a JSON field names a path, an HTML
 * field names a selector, and validation has already refused a document whose
 * shape disagrees with its `response`.
 */
export function extractFieldValue(
  row: unknown,
  field: DefinitionFieldSpec,
  html: boolean,
): string | null {
  if ("template" in field) return readTemplateField(row, field);
  if (html && "selector" in field) return readSelectorField(row as HtmlNode, field);
  return readField(row, field as DefinitionField);
}

/**
 * A numeric field: the definition's own transform when it declares one, `number`
 * when it does not.
 *
 * The declared transform must win — a `size` field says `"1.5 GB"` and only the
 * `size` transform turns that into bytes. Forcing `number` here would silently
 * ignore the author's choice and yield `null` for every human-readable size.
 */
export function extractNumberField(
  row: unknown,
  field: DefinitionFieldSpec | undefined,
  html: boolean,
): number | null {
  if (field === undefined || "template" in field) return null;
  const text = extractFieldValue(row, { ...field, transform: field.transform ?? "number" }, html);
  if (text === null) return null;
  const value = Number(text);
  return Number.isFinite(value) && value >= 0 ? value : null;
}
