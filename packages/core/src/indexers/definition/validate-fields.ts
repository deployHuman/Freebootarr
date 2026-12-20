/**
 * Field, transform, row and category validation helpers for the definition
 * validator. `validate.ts` owns the document-level rules and calls these.
 */

import { isRecord } from "../../json.js";
import { selectorProblem } from "./html.js";
import { parseDefinitionPath } from "./path.js";
import {
  DEFINITION_DATE_FORMATS,
  DEFINITION_MAX_PATH_DEPTH,
  DEFINITION_TRANSFORMS,
  DEFINITION_VARIABLES,
  DEFINITION_VERSION_HTML,
  type DefinitionCategory,
  type DefinitionDateFormat,
  type DefinitionField,
  type DefinitionFieldSpec,
  type DefinitionFields,
  type DefinitionRefusal,
  type DefinitionSelectorField,
  type DefinitionTemplateField,
  type DefinitionTransform,
} from "./types.js";

/** Collects refusals so one pass reports every problem, not just the first. */
export class Refusals {
  readonly list: DefinitionRefusal[] = [];

  add(field: string, code: DefinitionRefusal["code"], message: string): null {
    this.list.push({ field, code, message });
    return null;
  }
}

export function text(value: unknown, field: string, out: Refusals, max = 512): string | null {
  if (typeof value !== "string") return out.add(field, "bad-field", `${field} must be a string`);
  if (value.trim().length === 0) return out.add(field, "bad-field", `${field} must not be blank`);
  if (value.length > max) return out.add(field, "bad-field", `${field} is longer than ${max} characters`);
  return value;
}

export function positiveInt(value: unknown, field: string, out: Refusals, max: number): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    return out.add(field, "bad-limits", `${field} must be a positive integer`);
  }
  if (value > max) return out.add(field, "bad-limits", `${field} must not exceed ${max}`);
  return value;
}

/**
 * The base URL is the one field where a mistake is a security problem, so the
 * rules are stated rather than implied: https only, no credentials in the URL, no
 * query and no fragment. A definition that wants a proxy should say so through
 * the composition root, not by hiding a host in a userinfo segment.
 */
export function baseUrlOf(value: unknown, out: Refusals): string | null {
  const raw = text(value, "baseUrl", out, 2_048);
  if (raw === null) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return out.add("baseUrl", "bad-base-url", "baseUrl must be an absolute URL");
  }
  if (url.protocol !== "https:") {
    return out.add("baseUrl", "bad-base-url", "baseUrl must use https; a definition may not send a search in plaintext");
  }
  if (url.username !== "" || url.password !== "") {
    return out.add("baseUrl", "bad-base-url", "baseUrl must not carry credentials");
  }
  if (url.search !== "" || url.hash !== "") {
    return out.add("baseUrl", "bad-base-url", "baseUrl must not carry a query or fragment");
  }
  // The trailing slash is dropped so a path template is joined predictably.
  return url.origin + url.pathname.replace(/\/+$/, "");
}

/** `{name}` placeholders in a path template, and nothing else may be braced. */
export function variablesOf(pathText: string, out: Refusals): readonly string[] | null {
  const found: string[] = [];
  for (const match of pathText.matchAll(/\{([^}]*)\}/g)) {
    const name = match[1] ?? "";
    if (!(DEFINITION_VARIABLES as readonly string[]).includes(name)) {
      return out.add(
        "request.path",
        "bad-variable",
        `request.path uses {${name}}; a variable must be one of ${DEFINITION_VARIABLES.join(", ")}`,
      );
    }
    found.push(name);
  }
  // A stray brace is a typo that would be sent verbatim.
  const withoutVariables = pathText.replace(/\{[^}]*\}/g, "");
  if (withoutVariables.includes("{") || withoutVariables.includes("}")) {
    return out.add("request.path", "bad-variable", "request.path has an unclosed or unmatched brace");
  }
  return found;
}

export function pathOf(value: unknown, field: string, out: Refusals): string | null {
  const raw = text(value, field, out, 2_048);
  if (raw === null) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) {
    return out.add(field, "bad-path", `${field} must be relative to baseUrl, not absolute`);
  }
  // A `..` segment would let a definition walk out of the base it declared.
  const segments = raw.split(/[/?#]/);
  if (segments.includes("..")) return out.add(field, "bad-path", `${field} must not contain a .. segment`);
  if (!raw.startsWith("/")) return out.add(field, "bad-path", `${field} must start with /`);
  return raw;
}

function transformOf(value: unknown, field: string, out: Refusals): DefinitionTransform | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !(DEFINITION_TRANSFORMS as readonly string[]).includes(value)) {
    out.add(field, "bad-transform", `${field} must be one of ${DEFINITION_TRANSFORMS.join(", ")}`);
    return undefined;
  }
  return value as DefinitionTransform;
}

/**
 * The transform, format, pattern and fallback rules a JSON and an HTML field
 * share, in one place so the two field kinds cannot drift.
 */
function transformRulesOf(
  value: Record<string, unknown>,
  field: string,
  out: Refusals,
): Pick<DefinitionField, "transform" | "pattern" | "format" | "fallback"> | null {
  const transform = transformOf(value.transform, `${field}.transform`, out);
  if (value.transform !== undefined && transform === undefined) return null;

  let format: DefinitionDateFormat | undefined;
  if (value.format !== undefined) {
    if (typeof value.format !== "string" || !(DEFINITION_DATE_FORMATS as readonly string[]).includes(value.format)) {
      return out.add(`${field}.format`, "bad-date-format", `${field}.format must be one of ${DEFINITION_DATE_FORMATS.join(", ")}`);
    }
    format = value.format as DefinitionDateFormat;
  }

  let pattern: string | undefined;
  if (value.pattern !== undefined) {
    const raw = text(value.pattern, `${field}.pattern`, out, 1_024);
    if (raw === null) return null;
    try {
      // Compiled once at validation so a search never meets an invalid pattern.
      new RegExp(raw);
    } catch (error) {
      return out.add(`${field}.pattern`, "bad-regex", `${field}.pattern does not compile: ${(error as Error).message}`);
    }
    if (transform !== "regex") {
      return out.add(`${field}.pattern`, "bad-field", `${field}.pattern is only meaningful with transform "regex"`);
    }
    pattern = raw;
  }
  if (transform === "regex" && pattern === undefined) {
    return out.add(`${field}.pattern`, "bad-field", `${field} uses transform "regex" without a pattern`);
  }

  const fallback =
    value.fallback === undefined ? undefined : (text(value.fallback, `${field}.fallback`, out, 512) ?? undefined);

  return {
    ...(transform === undefined ? {} : { transform }),
    ...(pattern === undefined ? {} : { pattern }),
    ...(format === undefined ? {} : { format }),
    ...(fallback === undefined ? {} : { fallback }),
  };
}

function fieldOf(
  value: unknown,
  field: string,
  out: Refusals,
  html: boolean,
): DefinitionFieldSpec | null {
  if (isRecord(value) && value.template !== undefined) return templateFieldOf(value, field, out, html);
  if (html) return selectorFieldOf(value, field, out);
  if (!isRecord(value)) return out.add(field, "bad-field", `${field} must be an object`);
  if (value.selector !== undefined) {
    return out.add(
      `${field}.selector`,
      "bad-field",
      `${field}.selector is an HTML field and needs "version": ${DEFINITION_VERSION_HTML}; a version-1 definition reads a JSON path`,
    );
  }
  const path = text(value.path, `${field}.path`, out, 512);
  if (path === null) return null;
  if (parseDefinitionPath(path) === null) {
    return out.add(
      `${field}.path`,
      "field-path-too-deep",
      `${field}.path must be dotted names and numeric indexes only, at most ${DEFINITION_MAX_PATH_DEPTH} names deep`,
    );
  }
  const rules = transformRulesOf(value, field, out);
  if (rules === null) return null;

  return { path, ...rules };
}

/** `{path}` holes a template may carry, so a row can build a URL from its parts. */
const TEMPLATE_HOLE = /\{([^}]*)\}/g;

/**
 * A field built from other fields, e.g. `/download/{fid}/{filename}`.
 *
 * JSON rows only: an HTML row is read with selectors, and a template over them
 * would be a second language for no gain. Every hole is a path this reader
 * already validates, and the interpreter URL-encodes each value separately, so
 * a filename can never inject a segment.
 */
function templateFieldOf(
  value: Record<string, unknown>,
  field: string,
  out: Refusals,
  html: boolean,
): DefinitionTemplateField | null {
  if (html) {
    return out.add(`${field}.template`, "bad-template", `${field}.template builds a JSON field; an HTML row reads selectors`);
  }
  const template = text(value.template, `${field}.template`, out, 1_024);
  if (template === null) return null;

  let holes = 0;
  for (const match of template.matchAll(TEMPLATE_HOLE)) {
    const hole = (match[1] ?? "").trim();
    holes += 1;
    if (hole.length === 0 || parseDefinitionPath(hole) === null) {
      return out.add(
        `${field}.template`,
        "bad-template",
        `${field}.template names "${hole}", which is not a dotted row path`,
      );
    }
  }
  if (holes === 0) {
    return out.add(`${field}.template`, "bad-template", `${field}.template has no {path} to fill; use a text field`);
  }
  // A literal brace that is not a hole would be emitted verbatim; refusing it is
  // clearer than shipping a URL with `}` in it.
  if (template.replace(TEMPLATE_HOLE, "").includes("}")) {
    return out.add(`${field}.template`, "bad-template", `${field}.template has an unmatched "}"`);
  }

  const fallback =
    value.fallback === undefined ? undefined : (text(value.fallback, `${field}.fallback`, out, 512) ?? undefined);
  return { template, ...(fallback === undefined ? {} : { fallback }) };
}

/**
 * One HTML field: a selector from the closed subset, an optional attribute, then
 * the same transforms a JSON field uses.
 *
 * The selector is checked here, at load, by the same function the reader uses to
 * decide what it understands. A selector the reader cannot honour is a refusal
 * with a field name, never a column that quietly comes back empty on every row.
 */
function selectorFieldOf(
  value: unknown,
  field: string,
  out: Refusals,
): DefinitionSelectorField | null {
  if (!isRecord(value)) return out.add(field, "bad-field", `${field} must be an object`);
  if (value.path !== undefined) {
    return out.add(
      `${field}.path`,
      "bad-field",
      `${field}.path is a JSON field; an HTML definition reads a selector`,
    );
  }
  const selector = text(value.selector, `${field}.selector`, out, 512);
  if (selector === null) return null;
  const problem = selectorProblem(selector);
  if (problem !== null) {
    return out.add(`${field}.selector`, "bad-selector", `${field}.selector is not supported: ${problem}`);
  }
  const attr =
    value.attr === undefined ? undefined : (text(value.attr, `${field}.attr`, out, 64) ?? undefined);

  const rules = transformRulesOf(value, field, out);
  if (rules === null) return null;

  return {
    selector,
    ...(attr === undefined ? {} : { attr }),
    ...rules,
  };
}

export function fieldsOf(value: unknown, out: Refusals, html: boolean): DefinitionFields | null {
  if (!isRecord(value)) return out.add("rows.fields", "bad-field", "rows.fields must be an object");
  const title = fieldOf(value.title, "rows.fields.title", out, html);
  if (title === null) return null;

  const optional = [
    "downloadUrl",
    "infoUrl",
    "guid",
    "size",
    "publishedAt",
    "category",
    "seeders",
    "peers",
  ] as const;
  const fields: Record<string, DefinitionFieldSpec> = { title };
  for (const name of optional) {
    if (value[name] === undefined) continue;
    const parsed = fieldOf(value[name], `rows.fields.${name}`, out, html);
    if (parsed === null) continue;
    fields[name] = parsed;
  }

  // A row needs somewhere to send the caller: a link to resolve, or a page that
  // has one. Neither is a skip-at-search-time problem, it is a definition that
  // cannot produce a usable release at all.
  if (fields.downloadUrl === undefined && fields.infoUrl === undefined) {
    return out.add(
      "rows.fields",
      "bad-field",
      "rows.fields needs downloadUrl or infoUrl: a release without either cannot be downloaded",
    );
  }
  return fields as unknown as DefinitionFields;
}

export function categoriesOf(value: unknown, out: Refusals): readonly DefinitionCategory[] | null {
  if (!Array.isArray(value)) return out.add("categories", "bad-categories", "categories must be an array");
  if (value.length > 256) return out.add("categories", "bad-categories", "categories has more than 256 pairs");
  const pairs: DefinitionCategory[] = [];
  // Many site ids may legitimately mean one canonical (`8`, `9` and `11` are all
  // "Movies/SD" on one tracker), and a search for that canonical then asks the
  // site for all three. The reverse is the ambiguity worth refusing: a site id
  // that maps to two canonical ids makes a row's own label meaningless.
  const bySite = new Map<string, number>();
  value.forEach((entry, index) => {
    const field = `categories[${index}]`;
    if (!isRecord(entry)) {
      out.add(field, "bad-category-pair", `${field} must be an object`);
      return;
    }
    const canonical = positiveInt(entry.canonical, `${field}.canonical`, out, 100_000);
    const site = text(entry.site, `${field}.site`, out, 64);
    if (canonical === null || site === null) return;
    const already = bySite.get(site);
    if (already !== undefined && already !== canonical) {
      out.add(
        field,
        "bad-category-pair",
        `site id ${site} already maps to canonical ${already}; one site category cannot be two`,
      );
      return;
    }
    bySite.set(site, canonical);
    pairs.push({ canonical, site });
  });
  return pairs;
}
