/**
 * The validator: is this document a definition version 1 may interpret?
 *
 * Every rule here exists because the alternative is an interpreter that guesses.
 * A definition arrives from outside the process — an operator's file, a pasted
 * document — so the answer is either a fully-populated `IndexerDefinition` whose
 * every field has been checked, or a list of refusals naming the field and the
 * rule. There is no partial accept and no coercion: a definition that says
 * `"limit": "100"` is refused rather than read as 100, because a silent coercion
 * in a validator is how a document that means one thing runs as another.
 *
 * The checks are ordered by the cost of getting them wrong: identity and URL
 * first (a definition pointing somewhere unexpected is the security-relevant
 * case), then the request template (an unknown variable would build a request the
 * author did not mean), then the row walk and its transforms.
 */

import { CONFIG } from "../../config/index.js";
import { isRecord } from "../../json.js";
import { INDEXER_PRIVACY_LEVELS, INDEXER_PROTOCOLS, SEARCH_MODES } from "../types.js";
import { selectorProblem } from "./html.js";
import { parseDefinitionPath } from "./path.js";
import {
  DEFINITION_CREDENTIALS,
  DEFINITION_DATE_FORMATS,
  DEFINITION_MAX_PATH_DEPTH,
  DEFINITION_RESPONSE_MODES,
  DEFINITION_TRANSFORMS,
  DEFINITION_VARIABLES,
  DEFINITION_VERSION,
  DEFINITION_VERSION_HTML,
  DEFINITION_VERSIONS,
  type DefinitionCategory,
  type DefinitionCredential,
  type DefinitionDateFormat,
  type DefinitionField,
  type DefinitionFieldSpec,
  type DefinitionFields,
  type DefinitionRefusal,
  type DefinitionSelectorField,
  type DefinitionTemplateField,
  type DefinitionTransform,
  type DefinitionValidation,
  type DefinitionVersion,
  type IndexerDefinition,
} from "./types.js";

const ID_SLUG = /^[a-z0-9][a-z0-9._-]{1,63}$/;

/** Collects refusals so one pass reports every problem, not just the first. */
class Refusals {
  readonly list: DefinitionRefusal[] = [];

  add(field: string, code: DefinitionRefusal["code"], message: string): null {
    this.list.push({ field, code, message });
    return null;
  }
}

function text(value: unknown, field: string, out: Refusals, max = 512): string | null {
  if (typeof value !== "string") return out.add(field, "bad-field", `${field} must be a string`);
  if (value.trim().length === 0) return out.add(field, "bad-field", `${field} must not be blank`);
  if (value.length > max) return out.add(field, "bad-field", `${field} is longer than ${max} characters`);
  return value;
}

function positiveInt(value: unknown, field: string, out: Refusals, max: number): number | null {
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
function baseUrlOf(value: unknown, out: Refusals): string | null {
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
function variablesOf(pathText: string, out: Refusals): readonly string[] | null {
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

function pathOf(value: unknown, field: string, out: Refusals): string | null {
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

function fieldsOf(value: unknown, out: Refusals, html: boolean): DefinitionFields | null {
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

function categoriesOf(value: unknown, out: Refusals): readonly DefinitionCategory[] | null {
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

/**
 * Validate a document.
 *
 * The success arm returns a **new** object built only from checked fields, so an
 * extra property a definition happened to carry is dropped rather than travelling
 * into the interpreter where a later refactor might start reading it.
 */
export function validateDefinition(value: unknown): DefinitionValidation {
  const out = new Refusals();
  const delayCeiling = CONFIG.indexer.requestDelayMs.max ?? Number.MAX_SAFE_INTEGER;

  if (!isRecord(value)) {
    out.add("", "not-an-object", "a definition must be a JSON object");
    return { ok: false, errors: out.list };
  }

  const versionAccepted =
    typeof value.version === "number" && (DEFINITION_VERSIONS as readonly number[]).includes(value.version);
  if (!versionAccepted) {
    out.add(
      "version",
      "unknown-version",
      `version must be ${DEFINITION_VERSIONS.join(" or ")}; a definition written for another schema needs its own interpreter`,
    );
  }
  const version = versionAccepted ? (value.version as DefinitionVersion) : null;

  // The response mode decides the shape of `rows` and of every field, so it is
  // read before either and refused on the version that does not have it.
  let html = false;
  if (value.response !== undefined) {
    if (typeof value.response !== "string" || !(DEFINITION_RESPONSE_MODES as readonly string[]).includes(value.response)) {
      out.add("response", "bad-response", `response must be one of ${DEFINITION_RESPONSE_MODES.join(", ")}`);
    } else if (version === DEFINITION_VERSION) {
      out.add(
        "response",
        "bad-response",
        `response is only read by version ${DEFINITION_VERSION_HTML}; a version-1 definition reads JSON`,
      );
    } else {
      html = value.response === "html";
    }
  }

  const id = text(value.id, "id", out, 64);
  if (id !== null && !ID_SLUG.test(id)) {
    out.add("id", "bad-id", "id must be 2–64 characters of a-z, 0-9, dot, dash or underscore, starting with a letter or digit");
  }
  const name = text(value.name, "name", out, 120);

  const protocol = text(value.protocol, "protocol", out, 16);
  if (protocol !== null && !(INDEXER_PROTOCOLS as readonly string[]).includes(protocol)) {
    out.add("protocol", "bad-protocol", `protocol must be one of ${INDEXER_PROTOCOLS.join(", ")}`);
  }
  const privacy = text(value.privacy, "privacy", out, 16);
  if (privacy !== null && !(INDEXER_PRIVACY_LEVELS as readonly string[]).includes(privacy)) {
    out.add("privacy", "bad-privacy", `privacy must be one of ${INDEXER_PRIVACY_LEVELS.join(", ")}`);
  }
  const baseUrl = baseUrlOf(value.baseUrl, out);

  let requestDelayMs: number | undefined;
  if (value.requestDelayMs !== undefined) {
    if (typeof value.requestDelayMs !== "number" || !Number.isFinite(value.requestDelayMs) || value.requestDelayMs < 0) {
      out.add("requestDelayMs", "bad-delay", "requestDelayMs must be a non-negative number");
    } else if (value.requestDelayMs > delayCeiling) {
      // One home for the ceiling: a definition asking for more is refused rather
      // than silently slowed down, because the operator's setting is the authority
      // on how fast this install may hit a site.
      out.add(
        "requestDelayMs",
        "bad-delay",
        `requestDelayMs must not exceed ${delayCeiling}, which is the configured ceiling for a site definition`,
      );
    } else {
      requestDelayMs = value.requestDelayMs;
    }
  }

  // --- capabilities -------------------------------------------------------
  let capabilities: IndexerDefinition["capabilities"] | null = null;
  if (!isRecord(value.capabilities)) {
    out.add("capabilities", "no-modes", "capabilities must be an object");
  } else {
    const rawModes = value.capabilities.modes;
    const modes: Partial<Record<(typeof SEARCH_MODES)[number], boolean>> = {};
    if (!isRecord(rawModes)) {
      out.add("capabilities.modes", "no-modes", "capabilities.modes must be an object");
    } else {
      for (const mode of SEARCH_MODES) {
        const declared = rawModes[mode];
        if (declared === undefined) continue;
        if (typeof declared !== "boolean") {
          out.add(`capabilities.modes.${mode}`, "no-modes", `capabilities.modes.${mode} must be a boolean`);
          continue;
        }
        modes[mode] = declared;
      }
      // A mode declared `false` is the same as absent; keeping it would make
      // "the definition says no" and "the definition forgot" different states.
      for (const mode of SEARCH_MODES) if (modes[mode] === false) delete modes[mode];
      if (Object.keys(modes).length === 0) {
        out.add("capabilities.modes", "no-modes", "capabilities.modes must declare at least one mode it can answer");
      }
      if (modes.search !== true) {
        out.add(
          "capabilities.modes.search",
          "no-modes",
          "capabilities.modes.search must be true: every indexer answers a text search, and the dispatcher falls back to it",
        );
      }
    }

    const defaultLimit = positiveInt(value.capabilities.defaultLimit, "capabilities.defaultLimit", out, 1_000);
    const maxLimit = positiveInt(value.capabilities.maxLimit, "capabilities.maxLimit", out, 1_000);
    if (defaultLimit !== null && maxLimit !== null && defaultLimit > maxLimit) {
      out.add("capabilities.defaultLimit", "bad-limits", "defaultLimit must not exceed maxLimit");
    }

    const rawCategories = value.capabilities.categories;
    let canonicalCategories: number[] | null = null;
    if (!Array.isArray(rawCategories)) {
      out.add("capabilities.categories", "bad-categories", "capabilities.categories must be an array");
    } else {
      const categories: number[] = [];
      rawCategories.forEach((entry, index) => {
        const parsed = positiveInt(entry, `capabilities.categories[${index}]`, out, 100_000);
        if (parsed !== null) categories.push(parsed);
      });
      canonicalCategories = categories;
    }

    if (defaultLimit !== null && maxLimit !== null && canonicalCategories !== null) {
      capabilities = {
        modes,
        defaultLimit,
        maxLimit,
        categories: canonicalCategories,
      };
    }
  }

  // --- request ------------------------------------------------------------
  let request: IndexerDefinition["request"] | null = null;
  if (!isRecord(value.request)) {
    out.add("request", "bad-path", "request must be an object");
  } else {
    const path = pathOf(value.request.path, "request.path", out);
    if (path !== null) variablesOf(path, out);

    let headers: Record<string, string> | undefined;
    if (value.request.headers !== undefined) {
      if (!isRecord(value.request.headers)) {
        out.add("request.headers", "bad-header", "request.headers must be an object of strings");
      } else {
        headers = {};
        for (const [headerName, headerValue] of Object.entries(value.request.headers)) {
          if (!/^[A-Za-z0-9-]{1,64}$/.test(headerName)) {
            out.add(`request.headers.${headerName}`, "bad-header", "a header name must be letters, digits and dashes");
            continue;
          }
          // A definition may not set these: the shared client owns them, and a
          // definition that could override `host` or `content-length` would be
          // building its own request.
          if (["host", "content-length", "connection", "transfer-encoding"].includes(headerName.toLowerCase())) {
            out.add(`request.headers.${headerName}`, "bad-header", `${headerName} is owned by the HTTP client, not a definition`);
            continue;
          }
          const headerText = text(headerValue, `request.headers.${headerName}`, out, 1_024);
          if (headerText === null) continue;
          if (/[\r\n]/.test(headerText)) {
            out.add(`request.headers.${headerName}`, "bad-header", "a header value may not contain a newline");
            continue;
          }
          headers[headerName] = headerText;
        }
      }
    }

    let categorySeparator: string | undefined;
    if (value.request.categorySeparator !== undefined) {
      const raw = text(value.request.categorySeparator, "request.categorySeparator", out, 4);
      if (raw !== null) categorySeparator = raw;
    }

    if (path !== null) {
      request = {
        path,
        ...(headers === undefined ? {} : { headers }),
        ...(categorySeparator === undefined ? {} : { categorySeparator }),
      };
    }
  }

  // --- auth ---------------------------------------------------------------
  let auth: IndexerDefinition["auth"];
  if (value.auth !== undefined) {
    if (version === DEFINITION_VERSION) {
      out.add(
        "auth",
        "bad-auth",
        `auth is only read by version ${DEFINITION_VERSION_HTML}; a version-1 definition cannot declare a login`,
      );
    } else if (!isRecord(value.auth)) {
      out.add("auth", "bad-auth", "auth must be an object");
    } else {
      const authPath = pathOf(value.auth.path, "auth.path", out);
      const rawFields = value.auth.fields;
      let fields: Record<string, DefinitionCredential> | null = null;
      if (!isRecord(rawFields)) {
        out.add("auth.fields", "bad-auth", "auth.fields must be an object of site field name → credential");
      } else {
        const entries = Object.entries(rawFields);
        if (entries.length === 0 || entries.length > 8) {
          out.add("auth.fields", "bad-auth", "auth.fields must name between 1 and 8 form fields");
        } else {
          fields = {};
          for (const [name, credential] of entries) {
            // A form field name is the site's (`data[Login]`, `alt2FAToken`); it is
            // a name, not a path, and it must be printable and single-line.
            if (!/^[A-Za-z0-9._\[\]-]{1,64}$/.test(name)) {
              out.add(`auth.fields.${name}`, "bad-auth", "a form field name is letters, digits, dot, dash, underscore or brackets");
              continue;
            }
            if (typeof credential !== "string" || !(DEFINITION_CREDENTIALS as readonly string[]).includes(credential)) {
              out.add(
                `auth.fields.${name}`,
                "bad-auth",
                `auth.fields.${name} must be one of ${DEFINITION_CREDENTIALS.join(", ")}`,
              );
              continue;
            }
            fields[name] = credential as DefinitionCredential;
          }
          if (Object.keys(fields).length !== entries.length) fields = null;
        }
      }

      let successSelector: string | undefined;
      if (value.auth.successSelector !== undefined) {
        const selector = text(value.auth.successSelector, "auth.successSelector", out, 512);
        if (selector !== null) {
          const problem = selectorProblem(selector);
          if (problem !== null) {
            out.add("auth.successSelector", "bad-selector", `auth.successSelector is not supported: ${problem}`);
          } else {
            successSelector = selector;
          }
        }
      }
      let failureSelector: string | undefined;
      if (value.auth.failureSelector !== undefined) {
        const selector = text(value.auth.failureSelector, "auth.failureSelector", out, 512);
        if (selector !== null) {
          const problem = selectorProblem(selector);
          if (problem !== null) {
            out.add("auth.failureSelector", "bad-selector", `auth.failureSelector is not supported: ${problem}`);
          } else {
            failureSelector = selector;
          }
        }
      }

      if (authPath !== null && fields !== null) {
        auth = {
          path: authPath,
          fields,
          ...(successSelector === undefined ? {} : { successSelector }),
          ...(failureSelector === undefined ? {} : { failureSelector }),
        };
      }
    }
  }

  // --- rows ---------------------------------------------------------------
  let rows: IndexerDefinition["rows"] | null = null;
  if (!isRecord(value.rows)) {
    out.add("rows", "bad-rows-path", "rows must be an object");
  } else if (html) {
    if (value.rows.at !== undefined) {
      out.add("rows.at", "bad-rows-path", "an HTML definition names rows.selector; rows.at reads a JSON document");
    }
    const selector = text(value.rows.selector, "rows.selector", out, 512);
    if (selector !== null) {
      const problem = selectorProblem(selector);
      if (problem !== null) {
        out.add("rows.selector", "bad-selector", `rows.selector is not supported: ${problem}`);
      }
    }
    const fields = fieldsOf(value.rows.fields, out, true);
    if (selector !== null && selectorProblem(selector) === null && fields !== null) {
      rows = { selector, fields };
    }
  } else if (value.rows.selector !== undefined) {
    // One refusal, not two: the row walk is the wrong shape for this mode, and
    // reporting the missing `at` as well would describe a second problem that
    // is the same problem.
    out.add(
      "rows.selector",
      "bad-rows-path",
      `rows.selector is an HTML row walk and needs "response": "html" with version ${DEFINITION_VERSION_HTML}`,
    );
  } else {
    const at = text(value.rows.at, "rows.at", out, 512);
    if (at !== null && parseDefinitionPath(at) === null) {
      out.add("rows.at", "bad-rows-path", "rows.at must be a path to the array of rows");
    }
    const fields = fieldsOf(value.rows.fields, out, false);
    if (at !== null && fields !== null) rows = { at, fields };
  }

  const categories = categoriesOf(value.categories, out);

  if (out.list.length > 0) return { ok: false, errors: out.list };

  // Every value below is non-null because a refusal above would have returned.
  return {
    ok: true,
    definition: {
      version: (version ?? DEFINITION_VERSION),
      ...(html ? { response: "html" as const } : {}),
      id: id as string,
      name: name as string,
      protocol: protocol as IndexerDefinition["protocol"],
      privacy: privacy as IndexerDefinition["privacy"],
      baseUrl: baseUrl as string,
      ...(requestDelayMs === undefined ? {} : { requestDelayMs }),
      capabilities: capabilities as IndexerDefinition["capabilities"],
      request: request as IndexerDefinition["request"],
      ...(auth === undefined ? {} : { auth }),
      rows: rows as IndexerDefinition["rows"],
      categories: categories as readonly DefinitionCategory[],
    },
  };
}
